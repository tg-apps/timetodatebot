import type { CommandContext, Context } from "grammy";

import { HELP_MESSAGE } from "#constants";
import { getTimeUntilDate } from "#utils";

async function handle_start(context: CommandContext<Context>) {
  await context.replyWithRichMessage({ markdown: HELP_MESSAGE });
}

async function handle_help(context: CommandContext<Context>) {
  await context.replyWithRichMessage({ markdown: HELP_MESSAGE });
}

async function handle_newyear(context: CommandContext<Context>) {
  const response = getTimeUntilDate({ day: 1, month: 1, text: "Нового года" });
  await context.replyWithRichMessage({ markdown: response });
}

async function handle_christmas(context: CommandContext<Context>) {
  const response = getTimeUntilDate({ day: 7, month: 1, text: "Рождества" });
  await context.replyWithRichMessage({ markdown: response });
}

async function handle_summer(context: CommandContext<Context>) {
  const response = getTimeUntilDate({ day: 1, month: 6, text: "лета" });
  await context.replyWithRichMessage({ markdown: response });
}

export {
  handle_start,
  handle_help,
  handle_newyear,
  handle_christmas,
  handle_summer,
};

export { handle_birthday } from "./birthday";
export { handle_date } from "./date";
export {
  handle_customdate,
  handle_customdate_callback,
  handle_customdate_text,
} from "./customdate";
