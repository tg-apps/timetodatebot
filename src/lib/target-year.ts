function getTargetYear(
  now: Temporal.PlainDate,
  date: { day: number; month: number },
): number {
  const isFeb29 = date.day === 29 && date.month === 2;
  const thisYearTarget =
    isFeb29 && !now.inLeapYear ? { day: 28, month: 2 } : date;
  const candidate = now.with(thisYearTarget);
  if (now.until(candidate).sign >= 0) return now.year;
  return now.year + 1;
}

export { getTargetYear };
