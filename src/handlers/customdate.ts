import { eq, and } from "drizzle-orm";
import { InlineKeyboard } from "grammy";
import type { CallbackQueryContext, CommandContext, Context } from "grammy";
import type { User } from "grammy/types";

import { db } from "#db";
import { customDates } from "#db/schema";
import { getTimeUntilDate } from "#utils";

type CustomDate = {
  id: number;
  userId: number;
  name: string | null;
  day: number;
  month: number;
  year: number | null;
};

type PendingAction = { type: "add" } | { type: "edit"; id: number };

const pendingActions = new Map<string, PendingAction>();

function pendingKey(chatId: number, userId: number) {
  return `${chatId}:${userId}`;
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
  return input.slice(i).trim();
}

function parseDateInput(input: string):
  | {
      ok: true;
      data: { day: number; month: number; year?: number; name?: string };
    }
  | { ok: false } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false };

  // Numeric date prefix: DD MM [YYYY]. Spaces/underscores separate numeric tokens.
  // Preserve underscores/spaces in the optional name by slicing the original input.
  const parts = trimmed.replaceAll("_", " ").split(/\s+/).filter(Boolean);
  const numeric: number[] = [];
  let nameStart = 0;
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i]);
    if (Number.isInteger(n) && i < 3 && numeric.length === i) {
      numeric.push(n);
      nameStart = i + 1;
    } else {
      break;
    }
  }

  if (numeric.length === 2) {
    const day = numeric[0]!;
    const month = numeric[1]!;
    const name = sliceAfterTokens(trimmed, nameStart) || undefined;
    if (!isValidDate(day, month)) return { ok: false };
    return { ok: true, data: { day, month, name } };
  }
  if (numeric.length === 3) {
    const day = numeric[0]!;
    const month = numeric[1]!;
    const year = numeric[2]!;
    const name = sliceAfterTokens(trimmed, nameStart) || undefined;
    if (!isValidDate(day, month, year)) return { ok: false };
    return { ok: true, data: { day, month, year, name } };
  }

  return { ok: false };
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
    keyboard.text(dateLabel(date), `cd:view:${date.id}`).row();
  }
  keyboard.text("➕ Добавить дату", "cd:add");
  return keyboard;
}

function dateKeyboard(id: number) {
  return new InlineKeyboard()
    .text("✏️ Изменить", `cd:edit:${id}`)
    .text("🗑 Удалить", `cd:del:${id}`)
    .row()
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

async function listText(userId: number) {
  const dates = await getUserDates(userId);
  if (dates.length === 0) {
    return {
      text: "У тебя пока нет сохранённых дат\\.\n\nНажми «Добавить дату» или отправь команду:\n`/customdate 31 12` или `/customdate 31 12 2030 Название`",
      keyboard: new InlineKeyboard().text("➕ Добавить дату", "cd:add"),
    };
  }
  return {
    text: "Твои сохранённые даты:\n\nВыбери дату, чтобы посмотреть сколько до неё осталось, изменить или удалить\\.",
    keyboard: listKeyboard(dates),
  };
}

export async function handle_customdate(
  context: CommandContext<Context> & { from: User },
) {
  const userId = context.from.id;
  const chatId = context.chat.id;
  pendingActions.delete(pendingKey(chatId, userId));
  const input = context.match.trim();

  // Backward-compatible quick add: /customdate 31 12 [2030] [name...]
  if (input) {
    const parsed = parseDateInput(input);
    if (!parsed.ok) {
      await context.reply(
        "Пример использования команды\n`/customdate 31 12`\n`/customdate 31 12 2030`\n`/customdate 31 12 2030 День события`\n\nИли отправь `/customdate` без аргументов, чтобы управлять датами кнопками\\.",
        { parse_mode: "MarkdownV2" },
      );
      return;
    }

    const { day, month, year, name } = parsed.data;
    await db.insert(customDates).values({
      userId,
      day,
      month,
      year: year ?? null,
      name: name ?? null,
    });

    const formattedDate = formatDate({ day, month, year });
    const label = name
      ? `${escapeMd(name)} \\(\`${formattedDate}\`\\)`
      : `\`${formattedDate}\``;
    const view = await listText(userId);
    await context.reply(`Дата сохранена: ${label}\n\n${view.text}`, {
      parse_mode: "MarkdownV2",
      reply_markup: view.keyboard,
    });
    return;
  }

  const view = await listText(userId);
  await context.reply(view.text, {
    parse_mode: "MarkdownV2",
    reply_markup: view.keyboard,
  });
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

  if (data === "cd:list") {
    pendingActions.delete(key);
    const view = await listText(userId);
    await context
      .editMessageText(view.text, {
        parse_mode: "MarkdownV2",
        reply_markup: view.keyboard,
      })
      .catch(async () => {
        await context.reply(view.text, {
          parse_mode: "MarkdownV2",
          reply_markup: view.keyboard,
        });
      });
    await answer();
    return;
  }

  if (data === "cd:add") {
    const prompt =
      "Отправь дату сообщением в формате:\n`ДД ММ`\n`ДД ММ ГГГГ`\n`ДД ММ ГГГГ Название`\n\nНапример: `31 12 2030 Новый проект`";
    try {
      await context
        .editMessageText(prompt, {
          parse_mode: "MarkdownV2",
          reply_markup: cancelKeyboard(),
        })
        .catch(async () => {
          await context.reply(prompt, {
            parse_mode: "MarkdownV2",
            reply_markup: cancelKeyboard(),
          });
        });
      pendingActions.set(key, { type: "add" });
    } catch {
      pendingActions.delete(key);
    }
    await answer();
    return;
  }

  if (data.startsWith("cd:view:")) {
    const id = Number(data.slice("cd:view:".length));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    const date = await getUserDate(userId, id);
    if (!date) {
      await answer("Дата не найдена");
      const view = await listText(userId);
      await context
        .editMessageText(view.text, {
          parse_mode: "MarkdownV2",
          reply_markup: view.keyboard,
        })
        .catch(() => {});
      return;
    }
    const text = getTimeUntilDate({
      day: date.day,
      month: date.month,
      year: date.year,
      text: date.name ? escapeMd(date.name) : "твоей даты",
    });
    const header = `*${escapeMd(dateLabel(date))}*`;
    await context
      .editMessageText(`${header}\n\n${text}`, {
        parse_mode: "MarkdownV2",
        reply_markup: dateKeyboard(id),
      })
      .catch(async () => {
        await context.reply(`${header}\n\n${text}`, {
          parse_mode: "MarkdownV2",
          reply_markup: dateKeyboard(id),
        });
      });
    await answer();
    return;
  }

  if (data.startsWith("cd:edit:")) {
    const id = Number(data.slice("cd:edit:".length));
    if (!Number.isInteger(id)) return answer("Некорректная дата");
    const date = await getUserDate(userId, id);
    if (!date) {
      await answer("Дата не найдена");
      return;
    }
    const prompt =
      `Редактирование: *${escapeMd(dateLabel(date))}*\n\nОтправь новую дату сообщением в формате:\n` +
      "`ДД ММ`\n`ДД ММ ГГГГ`\n`ДД ММ ГГГГ Название`";
    try {
      await context
        .editMessageText(prompt, {
          parse_mode: "MarkdownV2",
          reply_markup: cancelKeyboard(),
        })
        .catch(async () => {
          await context.reply(prompt, {
            parse_mode: "MarkdownV2",
            reply_markup: cancelKeyboard(),
          });
        });
      pendingActions.set(key, { type: "edit", id });
    } catch {
      pendingActions.delete(key);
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
    await context
      .editMessageText(`Удалить дату *${escapeMd(dateLabel(date))}*?`, {
        parse_mode: "MarkdownV2",
        reply_markup: confirmDeleteKeyboard(id),
      })
      .catch(() => {});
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
    await context
      .editMessageText(`Дата удалена\\.\n\n${view.text}`, {
        parse_mode: "MarkdownV2",
        reply_markup: view.keyboard,
      })
      .catch(async () => {
        await context.reply(`Дата удалена\\.\n\n${view.text}`, {
          parse_mode: "MarkdownV2",
          reply_markup: view.keyboard,
        });
      });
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
  const pending = pendingActions.get(key);
  if (!pending) return false;

  const text = message.text.trim();
  if (text.startsWith("/")) {
    // let commands take over; clear pending to avoid confusion
    pendingActions.delete(key);
    return false;
  }

  const parsed = parseDateInput(text);
  if (!parsed.ok) {
    await context.reply(
      "Не понял дату\\. Отправь в формате:\n`ДД ММ`\n`ДД ММ ГГГГ`\n`ДД ММ ГГГГ Название`\n\nИли нажми «Отмена»\\.",
      { parse_mode: "MarkdownV2", reply_markup: cancelKeyboard() },
    );
    return true;
  }

  const { day, month, year, name } = parsed.data;

  if (pending.type === "add") {
    // Claim before awaiting insert to avoid duplicate inserts from concurrent updates.
    pendingActions.delete(key);
    try {
      await db.insert(customDates).values({
        userId,
        day,
        month,
        year: year ?? null,
        name: name ?? null,
      });
    } catch (error) {
      // Allow retry if the insert failed before completion.
      pendingActions.set(key, pending);
      throw error;
    }
    const formattedDate = formatDate({ day, month, year });
    const label = name
      ? `${escapeMd(name)} \\(\`${formattedDate}\`\\)`
      : `\`${formattedDate}\``;
    const view = await listText(userId);
    await context.reply(`Дата сохранена: ${label}\n\n${view.text}`, {
      parse_mode: "MarkdownV2",
      reply_markup: view.keyboard,
    });
    return true;
  }

  // edit
  const existing = await getUserDate(userId, pending.id);
  if (!existing) {
    pendingActions.delete(key);
    const view = await listText(userId);
    await context.reply(`Дата не найдена\\.\n\n${view.text}`, {
      parse_mode: "MarkdownV2",
      reply_markup: view.keyboard,
    });
    return true;
  }

  // Claim before awaiting update to avoid duplicate concurrent updates.
  pendingActions.delete(key);
  try {
    await db
      .update(customDates)
      .set({ day, month, year: year ?? null, name: name ?? null })
      .where(
        and(eq(customDates.id, pending.id), eq(customDates.userId, userId)),
      );
  } catch (error) {
    pendingActions.set(key, pending);
    throw error;
  }
  const updated = await getUserDate(userId, pending.id);
  const view = await listText(userId);
  const label = updated
    ? escapeMd(dateLabel(updated))
    : formatDate({ day, month, year });
  await context.reply(`Дата обновлена: *${label}*\n\n${view.text}`, {
    parse_mode: "MarkdownV2",
    reply_markup: view.keyboard,
  });
  return true;
}

function escapeMd(text: string): string {
  return text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}
