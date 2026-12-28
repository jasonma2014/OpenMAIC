export function lessonMinutes(periods: string): number | undefined {
  const value = periods
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(
      /[一二三四五六七八九两]?十[一二三四五六七八九]?|[一二三四五六七八九两]/gu,
      (number) => {
        const digit = (c: string) => '零一二三四五六七八九'.indexOf(c.replace('两', '二'));
        const [tens, ones] = number.split('十');
        if (ones === undefined) return String(digit(tens));
        return String((tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0));
      },
    );
  // A range, e.g. 5-10 分钟, is not a single playback target.
  if (/(?:^-\s*\d|\d\s*(?:分钟|分|课时|小时)?\s*[-~至到–—])/u.test(value)) return;
  const minutes = value.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分(?=$|\s|微课)|mins?\b|minutes?\b)/u);
  const hours = value.match(/(\d+(?:\.\d+)?)\s*(?:小时|hours?\b|hrs?\b)/u);
  const periodsCount = value.match(/^(\d+)\s*(?:课时|学时|节课?|periods?)$/u);
  // An explicit duration wins over a period count, e.g. "1 课时（40 分钟）".
  const total =
    minutes || hours
      ? Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0)
      : periodsCount
        ? Number(periodsCount[1]) * 45
        : /^\d+(\.\d+)?$/.test(value)
          ? Number(value)
          : undefined;
  return total && Number.isFinite(total) && total > 0 ? total : undefined;
}
