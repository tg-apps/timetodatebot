import { describe, it, expect, beforeEach, mock } from "bun:test";

import type { CallbackQueryContext, CommandContext, Context } from "grammy";
import type { User } from "grammy/types";

import { db } from "#db";
import { users, customDates } from "#db/schema";
import {
  handle_customdate,
  handle_customdate_callback,
  handle_customdate_text,
} from "#handlers/customdate";

import { setNow } from "./clock";

describe("handle_customdate", () => {
  let replyPayloads: Array<{
    text: string;
    options?: Record<string, unknown>;
  }> = [];
  let editPayloads: Array<{ text: string; options?: Record<string, unknown> }> =
    [];
  let answered: Array<string | undefined> = [];

  async function richReply(
    rich: { markdown: string },
    options?: Record<string, unknown>,
  ) {
    replyPayloads.push({ text: rich.markdown, options });
  }

  async function richEdit(
    rich: { markdown: string },
    options?: Record<string, unknown>,
  ) {
    editPayloads.push({ text: rich.markdown, options });
  }

  const commandContext = () =>
    ({
      replyWithRichMessage: mock(richReply),
      from: { id: 500 },
      chat: { id: 777 },
      match: "",
    }) as unknown as CommandContext<Context> & { from: User };

  const callbackContext = (data: string) =>
    ({
      callbackQuery: { data, message: { chat: { id: 777 } } },
      chat: { id: 777 },
      replyWithRichMessage: mock(richReply),
      editMessageText: mock(richEdit),
      answerCallbackQuery: mock(async (text?: string) => {
        answered.push(text);
      }),
      from: { id: 500 },
    }) as unknown as CallbackQueryContext<Context> & { from: User };

  const textContext = (text: string) =>
    ({
      replyWithRichMessage: mock(richReply),
      message: { text },
      chat: { id: 777 },
      from: { id: 500 },
    }) as unknown as Context & { from: User; message: { text: string } };

  beforeEach(async () => {
    setNow(Temporal.ZonedDateTime.from("2026-04-15T00:00:00[UTC]"));
    replyPayloads = [];
    editPayloads = [];
    answered = [];
    await db.delete(customDates);
    await db.delete(users);
    await db
      .insert(users)
      .values({ userId: 500, day: 1, month: 1 })
      .onConflictDoNothing();
    // clear module-level pending state
    await handle_customdate(commandContext());
    replyPayloads = [];
    editPayloads = [];
    answered = [];
  });

  it("shows empty list with add button", async () => {
    const ctx = commandContext();
    ctx.match = "";
    await handle_customdate(ctx);
    expect(replyPayloads).toHaveLength(1);
    expect(replyPayloads[0]!.text).toContain("нет сохранённых дат");
    expect(replyPayloads[0]!["options"]?.["reply_markup"]).toBeDefined();
  });

  it("adds a date via command args and shows it in list", async () => {
    const ctx = commandContext();
    ctx.match = "31 12 2030 Новый год";
    await handle_customdate(ctx);
    expect(replyPayloads[0]!.text).toContain("Дата сохранена");
    expect(replyPayloads[0]!.text).toContain("Новый год");

    replyPayloads = [];
    const listCtx = commandContext();
    listCtx.match = "";
    await handle_customdate(listCtx);
    expect(replyPayloads[0]!.text).toContain("Твои сохранённые даты");
    const keyboard = replyPayloads[0]!["options"]?.["reply_markup"] as {
      inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
    };
    const buttons = keyboard.inline_keyboard.flat();
    expect(buttons.some((b) => b.text.includes("Новый год"))).toBe(true);
  });

  it("supports add flow via button + text message", async () => {
    await handle_customdate_callback(callbackContext("cd:add"));
    expect(editPayloads[0]!.text).toContain("Ответь на это сообщение");

    const handled = await handle_customdate_text(textContext("1 6 Лето"));
    expect(handled).toBe(true);
    const lastReply = replyPayloads.at(-1);
    if (!lastReply) throw new Error("missing reply");
    expect(lastReply.text).toContain("Дата сохранена");
    expect(lastReply.text).toContain("Лето");

    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe("Лето");
  });

  it("preserves underscores in custom date names", async () => {
    const handled = await handle_customdate_text(textContext("1 6 my_name"));
    // no pending action, so should be ignored
    expect(handled).toBe(false);

    await handle_customdate_callback(callbackContext("cd:add"));
    const handled2 = await handle_customdate_text(textContext("1 6 my_name"));
    expect(handled2).toBe(true);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows[0]!.name).toBe("my_name");
  });

  it("supports edit and delete flows", async () => {
    await db
      .insert(customDates)
      .values({ userId: 500, day: 1, month: 1, year: 2030, name: "Событие" });
    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");

    // view
    await handle_customdate_callback(callbackContext(`cd:view:${row.id}`));
    const e1 = editPayloads.at(-1);
    if (!e1) throw new Error("missing");
    expect(e1.text).toContain("Событие");

    // edit
    await handle_customdate_callback(callbackContext(`cd:edit:${row.id}`));
    const e2 = editPayloads.at(-1);
    if (!e2) throw new Error("missing");
    expect(e2.text).toContain("Редактирование");
    await handle_customdate_text(textContext("2 2 2031 Новое"));
    const updated = await db.query.customDates.findFirst({
      where: (t, { eq }) => eq(t.id, row.id),
    });
    expect(updated?.day).toBe(2);
    expect(updated?.month).toBe(2);
    expect(updated?.year).toBe(2031);
    expect(updated?.name).toBe("Новое");

    // delete
    editPayloads = [];
    await handle_customdate_callback(callbackContext(`cd:del:${row.id}`));
    const e3 = editPayloads.at(-1);
    if (!e3) throw new Error("missing");
    expect(e3.text).toContain("Удалить дату");
    await handle_customdate_callback(callbackContext(`cd:delok:${row.id}`));
    const remaining = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(remaining).toHaveLength(0);
  });

  it("rejects invalid input during add flow", async () => {
    await handle_customdate_callback(callbackContext("cd:add"));
    const handled = await handle_customdate_text(textContext("not a date"));
    expect(handled).toBe(true);
    const lastReply2 = replyPayloads.at(-1);
    if (!lastReply2) throw new Error("missing reply");
    expect(lastReply2.text).toContain("Не понял дату");
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("shows a refresh button in the date view and refreshes the countdown", async () => {
    await db
      .insert(customDates)
      .values({ userId: 500, day: 1, month: 1, year: 2030, name: "Событие" });
    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");

    await handle_customdate_callback(callbackContext(`cd:view:${row.id}`));
    const first = editPayloads.at(-1);
    if (!first) throw new Error("missing view");
    expect(first.text).toContain("Событие");
    const keyboard = first["options"]?.["reply_markup"] as {
      inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
    };
    expect(
      keyboard.inline_keyboard
        .flat()
        .some((b) => b.callback_data === `cd:refresh:${row.id}`),
    ).toBe(true);

    setNow(Temporal.ZonedDateTime.from("2026-04-16T00:00:00[UTC]"));
    await handle_customdate_callback(callbackContext(`cd:refresh:${row.id}`));
    const second = editPayloads.at(-1);
    if (!second) throw new Error("missing refreshed view");
    expect(second.text).not.toBe(first.text);
    expect(second.text).toContain("Событие");
  });

  it("rejects names longer than the limit in all input flows", async () => {
    const longName = "x".repeat(49);
    const cmdCtx = commandContext();
    cmdCtx.match = `31 12 2030 ${longName}`;
    await handle_customdate(cmdCtx);
    expect(replyPayloads[0]!.text).toContain("слишком длинное");

    await handle_customdate_callback(callbackContext("cd:add"));
    const handled = await handle_customdate_text(
      textContext(`31 12 2030 ${longName}`),
    );
    expect(handled).toBe(true);
    expect(replyPayloads.at(-1)!.text).toContain("слишком длинное");

    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("clears pending add when the prompt cannot be delivered", async () => {
    const failingContext = callbackContext("cd:add");
    failingContext.editMessageText = mock(async () => {
      throw new Error("edit failed");
    });
    failingContext.replyWithRichMessage = mock(async () => {
      throw new Error("reply failed");
    });

    await handle_customdate_callback(failingContext);
    const handled = await handle_customdate_text(textContext("1 6 Лето"));
    expect(handled).toBe(false);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("does not reinstate pending input cancelled while the prompt was pending", async () => {
    let rejectEdit: ((error: Error) => void) | undefined;
    let editStarted!: () => void;
    const editStartedPromise = new Promise<void>((resolve) => {
      editStarted = resolve;
    });
    const slowContext = callbackContext("cd:add");
    slowContext.editMessageText = mock(async () => {
      editStarted();
      await new Promise<void>((_, reject) => {
        rejectEdit = reject;
      });
      return true as const;
    });
    slowContext.replyWithRichMessage = mock(async () => {
      throw new Error("reply failed");
    });

    const promptPromise = handle_customdate_callback(slowContext);
    await editStartedPromise;
    // Cancel pending input with /customdate before the prompt resolves.
    await handle_customdate(commandContext());
    expect(rejectEdit).toBeDefined();
    rejectEdit?.(new Error("edit failed"));
    await promptPromise;

    const handled = await handle_customdate_text(textContext("1 6 Лето"));
    expect(handled).toBe(false);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("claims a pending edit before awaiting the database", async () => {
    await db
      .insert(customDates)
      .values({ userId: 500, day: 1, month: 1, year: 2030, name: "Старое" });
    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");

    await handle_customdate_callback(callbackContext(`cd:edit:${row.id}`));
    const [first, second] = await Promise.all([
      handle_customdate_text(textContext("2 2 2031 Первое")),
      handle_customdate_text(textContext("3 3 2032 Второе")),
    ]);
    expect(first).toBe(true);
    expect(second).toBe(false);

    const updated = await db.query.customDates.findFirst({
      where: (t, { eq }) => eq(t.id, row.id),
    });
    expect(updated?.name).toBe("Первое");
    expect(updated?.day).toBe(2);
  });

  it("escapes special Markdown characters in custom date names", async () => {
    const name = "Release *v1* [x] <tag>";
    const cmdCtx = commandContext();
    cmdCtx.match = `31 12 2030 ${name}`;
    await handle_customdate(cmdCtx);
    expect(replyPayloads[0]!.text).toContain(
      "Release \\*v1\\* \\[x\\] \\<tag\\>",
    );

    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");
    await handle_customdate_callback(callbackContext(`cd:view:${row.id}`));
    const view = editPayloads.at(-1);
    if (!view) throw new Error("missing view");
    expect(view.text).toContain(
      "До Release \\*v1\\* \\[x\\] \\<tag\\> осталось",
    );
  });

  it("does not restore a cancelled pending action after a failed DB write", async () => {
    await handle_customdate_callback(callbackContext("cd:add"));
    const dbMutable = db as unknown as {
      insert: typeof db.insert;
    };
    const originalInsert = dbMutable.insert.bind(db);
    let rejectInsert: ((error: Error) => void) | undefined;
    dbMutable.insert = (() => ({
      values: () =>
        new Promise((_, reject) => {
          rejectInsert = reject;
        }),
    })) as unknown as typeof db.insert;

    const pending = handle_customdate_text(textContext("1 6 Лето"));
    await handle_customdate_callback(callbackContext("cd:list"));
    rejectInsert?.(new Error("db down"));
    await expect(pending).rejects.toThrow("db down");
    dbMutable.insert = originalInsert;

    const handled = await handle_customdate_text(textContext("2 7 Другое"));
    expect(handled).toBe(false);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("treats a non-4-digit third token as part of the name", async () => {
    const ctx = commandContext();
    ctx.match = "31 12 5 лет свадьбы";
    await handle_customdate(ctx);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.year).toBeNull();
    expect(rows[0]!.name).toBe("5 лет свадьбы");
  });

  it("strips underscore separators before the name but keeps inner underscores", async () => {
    const ctx = commandContext();
    ctx.match = "31_12_2030_Name_here";
    await handle_customdate(ctx);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe("Name_here");
  });

  it("renders yearless Feb 29 countdown in non-leap years", async () => {
    setNow(Temporal.ZonedDateTime.from("2026-04-15T00:00:00[UTC]"));
    const ctx = commandContext();
    ctx.match = "29 2";
    await handle_customdate(ctx);
    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");
    await handle_customdate_callback(callbackContext(`cd:view:${row.id}`));
    const view = editPayloads.at(-1);
    if (!view) throw new Error("missing view");
    expect(view.text).not.toContain("Некорректная дата");
  });

  it("enforces a per-user date limit", async () => {
    for (let i = 0; i < 100; i++) {
      await db.insert(customDates).values({
        userId: 500,
        day: 1,
        month: 1,
        year: 2000 + i,
        name: `d${i}`,
      });
    }
    const cmdCtx = commandContext();
    cmdCtx.match = "2 2 2031 extra";
    await handle_customdate(cmdCtx);
    expect(replyPayloads[0]!.text).toContain("не больше 100");

    await handle_customdate_callback(callbackContext("cd:add"));
    const lastEdit = editPayloads.at(-1);
    expect(lastEdit?.text).toContain("не больше 100");

    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(100);
  });

  it("enforces the date limit atomically across concurrent adds", async () => {
    for (let i = 0; i < 99; i++) {
      await db.insert(customDates).values({
        userId: 500,
        day: 1,
        month: 1,
        year: 2000 + i,
        name: `d${i}`,
      });
    }
    const a = commandContext();
    a.match = "2 2 2031 A";
    const b = commandContext();
    b.match = "3 3 2032 B";
    await Promise.all([handle_customdate(a), handle_customdate(b)]);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(100);
  });

  it("does not revive a claimed add after a slash command during DB failure", async () => {
    await handle_customdate_callback(callbackContext("cd:add"));
    const dbMutable = db as unknown as {
      insert: typeof db.insert;
    };
    const originalInsert = dbMutable.insert.bind(db);
    let rejectInsert: ((error: Error) => void) | undefined;
    dbMutable.insert = (() => ({
      values: () =>
        new Promise((_, reject) => {
          rejectInsert = reject;
        }),
    })) as unknown as typeof db.insert;

    try {
      const pending = handle_customdate_text(textContext("1 6 Лето"));
      // let the handler claim the action and reach the insert
      await new Promise((r) => setTimeout(r, 20));
      const handledCommand = await handle_customdate_text(textContext("/help"));
      expect(handledCommand).toBe(false);
      expect(rejectInsert).toBeDefined();
      rejectInsert?.(new Error("db down"));
      await expect(pending).rejects.toThrow("db down");
    } finally {
      dbMutable.insert = originalInsert;
    }

    const handled = await handle_customdate_text(textContext("2 7 Другое"));
    expect(handled).toBe(false);
    const rows = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    expect(rows).toHaveLength(0);
  });

  it("does not revive a cancelled edit prompt after a slow lookup", async () => {
    await db
      .insert(customDates)
      .values({ userId: 500, day: 1, month: 1, year: 2030, name: "Старое" });
    const [row] = await db.query.customDates.findMany({
      where: (t, { eq }) => eq(t.userId, 500),
    });
    if (!row) throw new Error("missing row");

    const customDatesQuery = db.query.customDates as unknown as {
      findFirst: (...args: unknown[]) => Promise<unknown>;
    };
    const originalFindFirst = customDatesQuery.findFirst.bind(
      db.query.customDates,
    );
    let resolveLookup: ((value: unknown) => void) | undefined;
    customDatesQuery.findFirst = () =>
      new Promise((resolve) => {
        resolveLookup = resolve;
      });

    const callbackPromise = handle_customdate_callback(
      callbackContext(`cd:edit:${row.id}`),
    );
    await handle_customdate_callback(callbackContext("cd:list"));
    resolveLookup?.(row);
    await callbackPromise;
    customDatesQuery.findFirst = originalFindFirst;

    const handled = await handle_customdate_text(textContext("2 2 2031 Новое"));
    expect(handled).toBe(false);
    const unchanged = await db.query.customDates.findFirst({
      where: (t, { eq }) => eq(t.id, row.id),
    });
    expect(unchanged?.name).toBe("Старое");
  });
});
