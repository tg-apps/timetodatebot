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

  const commandContext = () =>
    ({
      reply: mock(async (text: string, options?: Record<string, unknown>) => {
        replyPayloads.push({ text, options });
      }),
      from: { id: 500 },
      chat: { id: 777 },
      match: "",
    }) as unknown as CommandContext<Context> & { from: User };

  const callbackContext = (data: string) =>
    ({
      callbackQuery: { data, message: { chat: { id: 777 } } },
      chat: { id: 777 },
      reply: mock(async (text: string, options?: Record<string, unknown>) => {
        replyPayloads.push({ text, options });
      }),
      editMessageText: mock(
        async (text: string, options?: Record<string, unknown>) => {
          editPayloads.push({ text, options });
        },
      ),
      answerCallbackQuery: mock(async (text?: string) => {
        answered.push(text);
      }),
      from: { id: 500 },
    }) as unknown as CallbackQueryContext<Context> & { from: User };

  const textContext = (text: string) =>
    ({
      reply: mock(async (text: string, options?: Record<string, unknown>) => {
        replyPayloads.push({ text, options });
      }),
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
    expect(editPayloads[0]!.text).toContain("Отправь дату сообщением");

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
});
