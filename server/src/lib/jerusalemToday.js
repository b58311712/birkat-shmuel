// היום והחודש הנוכחיים בשעון ישראל - לא תלוי באזור הזמן של השרת.
export function jerusalemToday(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { day: Number(parts.day), month: `${parts.year}-${parts.month}` };
}
