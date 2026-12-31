import { eq, and } from "drizzle-orm";
import { InlineKeyboard } from "grammy";
import type { CallbackQueryContext, CommandContext, Context } from "grammy";
import type { User } from "grammy/types";

import { db } from "#db";
import { customDates } from "#db/schema";
import { getTimeUntilDate } from "#utils";

const MAX_NAME_LENGTH = 48;
const MAX_BUTTON_TEXT_LENGTH = 64;
const MAX_DATES_PER_USER = 100;

type CustomDate = {
  id: number;
  userId: number;
  name: string | null;
  day: number;
  month: number;
  year: number | null;
};

type PendingAction = { token: number } & (
  | { type: "add" }
  | { type: "edit"; id: number }
);

const pendingActions = new Map<string, PendingAction>();
const claimedTokens = new Map<string, number>();
let nextActionToken = 0;

function pendingKey(chatId: number, userId: number) {
  return `${chatId}:${userId}`;
}

function newPendingAction(
  action: { type: "add" } | { type: "edit"; id: number },
): PendingAction {
  return { ...action, token: ++nextActionToken };
}

function ownsPending(key: string, action: PendingAction) {
  return pendingActions.get(key)?.token === action.token;
}

function clearPending(key: string) {
  pendingActions.delete(key);
  claimedTokens.delete(key);
}

function setPending(key: string, action: PendingAction) {
  pendingActions.set(key, action);
  claimedTokens.delete(key);
}

function claimPending(key: string, action: PendingAction): boolean {
  if (!ownsPending(key, action)) return false;
  pendingActions.delete(key);
  claimedTokens.set(key, action.token);
  return true;
}

function restorePending(key: string, action: PendingAction) {
  if (claimedTokens.get(key) !== action.token) return;
  claimedTokens.delete(key);
  if (!pendingActions.has(key)) pendingActions.set(key, action);
}

function releaseClaim(key: string, action: PendingAction) {
  if (claimedTokens.get(key) === action.token) claimedTokens.delete(key);
}

function formatDate(date: {
  day: number;
  month: number;
  year?: number | null;
}) {
  const d = date.day.toString().padStart(2, "0");
  const m = date.month.toString().padStart(2, "0");
  return `${d}.${m}${date.year ? `.${date.year}` : ""}`;
}

function dateLabel(date: CustomDate) {
  const base = formatDate(date);
  return date.name ? `${date.name} — ${base}` : base;
}

function buttonLabel(date: CustomDate) {
  const label = dateLabel(date);
  return label.length > MAX_BUTTON_TEXT_LENGTH
    ? `${label.slice(0, MAX_BUTTON_TEXT_LENGTH - 3)}...`
    : label;
}

function escapeRich(text: string): string {
  return text.replace(/([\\*_`~[\]<>|=#$])/g, "\\$1");
}

function sliceAfterTokens(input: string, count: number): string {
  let seen = 0;
  let i = 0;
  const isSep = (c: string) => /\s|_/.test(c);
  while (i < input.length && seen < count) {
    while (i < input.length && isSep(input[i]!)) i++;
    if (i >= input.length) break;
    while (i < input.length && !isSep(input[i]!)) i++;
    seen++;
  }
  // Consume separators between numeric prefix and name, but preserve underscores inside the name.
  while (i < input.length && isSep(input[i]!)) i++;
  return input.slice(i).trim();
}

type ParseResult =
  | {
      ok: true;
      data: { day: number; month: number; year?: number; name?: string };
    }
  | { ok: false; reason: "invalid_date" | "name_too_long" };

function parseDateInput(input: string): ParseResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "invalid_date" };

  // Numeric date prefix: DD MM [YYYY]. Spaces/underscores separate numeric tokens.
  // Preserve underscores/spaces in the optional name by slicing the original input.
  const parts = trimmed.replaceAll("_", " ").split(/\s+/).filter(Boolean);
  const numeric: number[] = [];
  let nameStart = 0;
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i]!;
    const n = Number(raw);
    if (!Number.isInteger(n)) break;
    if ((i === 0 || i === 1) && numeric.length === i) {
      numeric.push(n);
      nameStart = i + 1;
      continue;
    }
    // Treat third token as year only when it is a 4-digit value.
    if (i === 2 && numeric.length === 2 && /^\d{4}$/.test(raw)) {
      numeric.push(n);
      nameStart = i + 1;
    }
    break;
  }

  let result:
    | { day: number; month: number; year?: number; name?: string }
    | undefined;

  if (numeric.length === 2) {
    const day = numeric[0]!;
    const month = numeric[1]!;
    const name = sliceAfterTokens(trimmed, nameStart) || undefined;
    if (!isValidDate(day, month)) return { ok: false, reason: "invalid_date" };
    result = { day, month, name };
  } else if (numeric.length === 3) {
    const day = numeric[0]!;
    const month = numeric[1]!;
    const year = numeric[2]!;
    const name = sliceAfterTokens(trimmed, nameStart) || undefined;
    if (!isValidDate(day, month, year))
      return { ok: false, reason: "invalid_date" };
    result = { day, month, year, name };
  }

  if (!result) return { ok: false, reason: "invalid_date" };
  if (result.name && result.name.length > MAX_NAME_LENGTH)
    return { ok: false, reason: "name_too_long" };
  return { ok: true, data: result };
}

function isValidDate(day: number, month: number, year?: number) {
  try {
    new Temporal.PlainDate(year ?? 2024, month, day);
    if (year !== undefined && (year < 1 || year > 9999)) return false;
    return true;
  } catch {
    return false;
  }
}

async function getUserDates(userId: number): Promise<CustomDate[]> {
  return await db.query.customDates.findMany({
    where: (t, { eq }) => eq(t.userId, userId),
    orderBy: (t, { asc }) => [asc(t.month), asc(t.day), asc(t.year), asc(t.id)],
  });
}

async function getUserDatesCount(userId: number): Promise<number> {
  const rows = await db.query.customDates.findMany({
    where: (t, { eq }) => eq(t.userId, userId),
    columns: { id: true },
  });
  return rows.length;
}

const addLocks = new Map<number, Promise<void>>();

async function withAddLock<T>(
  userId: number,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = addLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prev.then(() => current);
  addLocks.set(userId, queued);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (addLocks.get(userId) === queued) addLocks.delete(userId);
  }
}

async function getUserDate(
  userId: number,
  id: number,
): Promise<CustomDate | null> {
  const row = await db.query.customDates.findFirst({
    where: (t, { and, eq }) => and(eq(t.userId, userId), eq(t.id, id)),
  });
  return row ?? null;
}

function listKeyboard(dates: CustomDate[]) {
  const keyboard = new InlineKeyboard();
  for (const date of dates) {
    keyboard.text(buttonLabel(date), `cd:view:${date.id}`).row();
  }
  keyboard.text("➕ Добавить дату", "cd:add");
  return keyboard;
}

function dateKeyboard(id: number) {
  return new InlineKeyboard()
    .text("✏️ Изменить", `cd:edit:${id}`)
    .text("🗑 Удалить", `cd:del:${id}`)
    .row()
    .text("🔄 Обновить", `cd:refresh:${id}`)
    .text("⬅️ К списку", "cd:list");
}

function confirmDeleteKeyboard(id: number) {
  return new InlineKeyboard()
    .text("✅ Да, удалить", `cd:delok:${id}`)
    .text("Отмена", `cd:view:${id}`)
    .row();
}

function cancelKeyboard() {
  return new InlineKeyboard().text("Отмена", "cd:list");
}

const USAGE_MESSAGE =
  "Пример использования команды  \n`/customdate 31 12`  \n`/customdate 31 12 2030`  \n`/customdate 31 12 2030 День события`\n\nИли отправь `/customdate` без аргументов, чтобы управлять датами кнопками.";

const INVALID_INPUT_MESSAGE =
  "Не понял дату. Ответь на это сообщение в формате:  \n`ДД ММ`  \n`ДД ММ ГГГГ`  \n`ДД ММ ГГГГ Название`\n\nИли нажми «Отмена».";

const NAME_TOO_LONG_MESSAGE = `Название слишком длинное (максимум ${MAX_NAME_LENGTH} символов).`;
const TOO_MANY_DATES_MESSAGE = `Можно сохранить не больше ${MAX_DATES_PER_USER} дат. Удали лишние, чтобы добавить новую.`;

const ADD_PROMPT =
  "Ответь на это сообщение датой в формате:  \n`ДД ММ`  \n`ДД ММ ГГГГ`  \n`ДД ММ ГГГГ Название`\n\nНапример: `31 12 2030 Новый проект`";

async function listText(userId: number) {
  const dates = await getUserDates(userId);
  if (dates.length === 0) {
    return {
      markdown:
        "У тебя пока нет сохранённых дат.\n\nНажми «Добавить дату» или отправь команду:  \n`/customdate 31 12` или `/customdate 31 12 2030 Название`",
      keyboard: new InlineKeyboard().text("➕ Добавить дату", "cd:add"),
    };
  }
  return {
    markdown:
      "Твои сохранённые даты:\n\nВыбери дату, чтобы посмотреть сколько до неё осталось, изменить или удалить.",
    keyboard: listKeyboard(dates),
  };
}

function formattedDateLabel(name: string | undefined, formattedDate: string) {
  return name
    ? `${escapeRich(name)} (\`${formattedDate}\`)`
    : `\`${formattedDate}\``;
}

export async function handle_customdate(
  context: CommandContext<Context> & { from: User },
) {
  const userId = context.from.id;
  const chatId = context.chat.id;
  clearPending(pendingKey(chatId, userId));
  const input = context.match.trim();

  // Backward-compatible quick add: /customdate 31 12 [2030] [name...]
  if (input) {
    const parsed = parseDateInput(input);
    if (!parsed.ok) {
      await context.replyWithRichMessage({
        markdown:
          parsed.reason === "name_too_long"
            ? NAME_TOO_LONG_MESSAGE
            : USAGE_MESSAGE,
      });
      return;
    }

    const { day, month, year, name } = parsed.data;
    const inserted = await withAddLock(userId, async () => {
      const count = await getUserDatesCount(userId);
      if (count >= MAX_DATES_PER_USER) return false;
      await db.insert(customDates).values({
        userId,
        day,
        month,
        year: year ?? null,
        name: name ?? null,
      });
      return true;
    });
    if (!inserted) {
      await context.replyWithRichMessage({ markdown: TOO_MANY_DATES_MESSAGE });
      return;
    }

    const formattedDate = formatDate({ day, month, year });
    const label = formattedDateLabel(name, formattedDate);
    const view = await listText(userId);
    await context.replyWithRichMessage(
      { markdown: `Дата сохранена: ${label}\n\n${view.markdown}` },
      { reply_markup: view.keyboard },
    );
    return;
  }

  const view = await listText(userId);
  await context.replyWithRichMessage(
    { markdown: view.markdown },
    { reply_markup: view.keyboard },
  );
}

export async function handle_customdate_callback(
  context: CallbackQueryContext<Context>,
) {
  const chatId = context.chat?.id ?? context.callbackQuery.message?.chat.id;
  const userId = context.from.id;
  if (chatId === undefined) {
    await context.answerCallbackQuery();
    return;
  }
  const key = pendingKey(chatId, userId);
  const data = context.callbackQuery.data;
  if (!data.startsWith("cd:")) return;

  const answer = async (text?: string) => {
    try {
      await context.answerCallbackQuery(text);
    } catch {
      // ignore stale callbacks
    }
  };

  const editOrReply = async (
    markdown: string,
    reply_markup: InlineKeyboard,
  ) => {
    await context
      .editMessageText({ markdown }, { reply_markup })
      .catch(async (error) => {
        if (isMessageNotModified(error)) return;
        await context.replyWithRichMessage({ markdown }, { reply_markup });
      });
  };

  if (data === "cd:list") {
    clearPending(key);
    const view = await listText(userId);
    await editOrReply(view.markdown, view.keyboard);
    await answer();
    return;
  }

  if (data === "cd:add") {
    const action = newPendingAction({ type: "add" });
    setPending(key, action);
    let count: number;
    try {
      count = await getUserDatesCount(userId);
    } catch (error) {
      if (ownsPending(key, action)) clearPending(key);
      throw error;
    }
    if (!ownsPending(key, action)) {
      await answer();
      return;
    }
    if (count >= MAX_DATES_PER_USER) {
      if (ownsPending(key, action)) clearPending(key);
      await answer("Слишком много дат");
      await editOrReply(
        TOO_MANY_DATES_MESSAGE,
        (await listText(userId)).keyboard,
      );
      return;
    }
    try {
      await editOrReply(ADD_PROMPT, cancelKeyboard());
    } catch {
      if (ownsPending(key, action)) clearPending(key);
    }
    await answer();
    return;
  }

  if (data.startsWith("cd:view:") || data.startsWith("cd:refresh:")) {
    const id = Number(data.split(":").at(-1));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    const date = await getUserDate(userId, id);
    if (!date) {
      await answer("Дата не найдена");
      const view = await listText(userId);
      await editOrReply(view.markdown, view.keyboard).catch(() => {});
      return;
    }
    const text = getTimeUntilDate({
      day: date.day,
      month: date.month,
      year: date.year,
      text: date.name ? escapeRich(date.name) : "твоей даты",
    });
    const header = `**${escapeRich(dateLabel(date))}**`;
    await editOrReply(`${header}\n\n${text}`, dateKeyboard(id));
    await answer();
    return;
  }

  if (data.startsWith("cd:edit:")) {
    const id = Number(data.slice("cd:edit:".length));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    const action = newPendingAction({ type: "edit", id });
    setPending(key, action);
    let date: CustomDate | null;
    try {
      date = await getUserDate(userId, id);
    } catch (error) {
      if (ownsPending(key, action)) clearPending(key);
      throw error;
    }
    if (!ownsPending(key, action)) {
      await answer();
      return;
    }
    if (!date) {
      if (ownsPending(key, action)) clearPending(key);
      await answer("Дата не найдена");
      return;
    }
    const prompt =
      `Редактирование: **${escapeRich(dateLabel(date))}**\n\nОтправь новую дату ответом на это сообщение в формате:  \n` +
      "`ДД ММ`  \n`ДД ММ ГГГГ`  \n`ДД ММ ГГГГ Название`";
    try {
      await editOrReply(prompt, cancelKeyboard());
    } catch {
      if (ownsPending(key, action)) clearPending(key);
    }
    await answer();
    return;
  }

  if (data.startsWith("cd:del:")) {
    const id = Number(data.slice("cd:del:".length));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    const date = await getUserDate(userId, id);
    if (!date) {
      await answer("Дата не найдена");
      return;
    }
    await editOrReply(
      `Удалить дату **${escapeRich(dateLabel(date))}**?`,
      confirmDeleteKeyboard(id),
    );
    await answer();
    return;
  }

  if (data.startsWith("cd:delok:")) {
    const id = Number(data.slice("cd:delok:".length));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    await db
      .delete(customDates)
      .where(and(eq(customDates.id, id), eq(customDates.userId, userId)));
    const view = await listText(userId);
    await editOrReply(`Дата удалена.\n\n${view.markdown}`, view.keyboard);
    await answer("Удалено");
    return;
  }

  await answer();
}

export async function handle_customdate_text(
  context: Context,
): Promise<boolean> {
  const from = context.from;
  const message = context.message;
  const chat = context.chat;
  if (
    !from ||
    !chat ||
    !message ||
    !("text" in message) ||
    typeof message.text !== "string"
  )
    return false;
  const userId = from.id;
  const key = pendingKey(chat.id, userId);
  const text = message.text.trim();
  if (text.startsWith("/")) {
    // let commands take over; clear pending/claimed action to avoid confusion
    clearPending(key);
    return false;
  }

  const pending = pendingActions.get(key);
  if (!pending) return false;

  const parsed = parseDateInput(text);
  if (!parsed.ok) {
    await context.replyWithRichMessage(
      {
        markdown:
          parsed.reason === "name_too_long"
            ? NAME_TOO_LONG_MESSAGE
            : INVALID_INPUT_MESSAGE,
      },
      { reply_markup: cancelKeyboard() },
    );
    return true;
  }

  const { day, month, year, name } = parsed.data;

  // Claim before awaiting any DB call so concurrent updates/cancellations cannot consume the same action.
  if (!claimPending(key, pending)) return false;

  if (pending.type === "add") {
    let inserted = false;
    try {
      inserted = await withAddLock(userId, async () => {
        const count = await getUserDatesCount(userId);
        if (count >= MAX_DATES_PER_USER) return false;
        await db.insert(customDates).values({
          userId,
          day,
          month,
          year: year ?? null,
          name: name ?? null,
        });
        return true;
      });
    } catch (error) {
      restorePending(key, pending);
      throw error;
    }
    if (!inserted) {
      releaseClaim(key, pending);
      const view = await listText(userId);
      await context.replyWithRichMessage(
        { markdown: `${TOO_MANY_DATES_MESSAGE}\n\n${view.markdown}` },
        { reply_markup: view.keyboard },
      );
      return true;
    }
    releaseClaim(key, pending);
    const formattedDate = formatDate({ day, month, year });
    const label = formattedDateLabel(name, formattedDate);
    const view = await listText(userId);
    await context.replyWithRichMessage(
      { markdown: `Дата сохранена: ${label}\n\n${view.markdown}` },
      { reply_markup: view.keyboard },
    );
    return true;
  }

  // edit
  let updated: CustomDate | null;
  try {
    const existing = await getUserDate(userId, pending.id);
    if (!existing) {
      const view = await listText(userId);
      await context.replyWithRichMessage(
        { markdown: `Дата не найдена.\n\n${view.markdown}` },
        { reply_markup: view.keyboard },
      );
      return true;
    }

    await db
      .update(customDates)
      .set({ day, month, year: year ?? null, name: name ?? null })
      .where(
        and(eq(customDates.id, pending.id), eq(customDates.userId, userId)),
      );
    updated = await getUserDate(userId, pending.id);
  } catch (error) {
    restorePending(key, pending);
    throw error;
  }
  releaseClaim(key, pending);

  const view = await listText(userId);
  const label = updated
    ? escapeRich(dateLabel(updated))
    : formatDate({ day, month, year });
  await context.replyWithRichMessage(
    { markdown: `Дата обновлена: **${label}**\n\n${view.markdown}` },
    { reply_markup: view.keyboard },
  );
  return true;
}

function isMessageNotModified(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "description" in error &&
    typeof error.description === "string" &&
    error.description.toLowerCase().includes("message is not modified")
  );
}
