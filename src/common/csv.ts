/**
 * One CSV field. Quoted when needed (RFC 4180), and a leading =, +, -, @,
 * tab or carriage return gets a ' in front, so spreadsheet apps show the text
 * instead of running it as a formula (CSV injection). Customer names and
 * emails are user input, so this matters.
 */
export function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One CSV line, ending in CRLF as RFC 4180 says. */
export function csvRow(values: (string | number | null | undefined)[]): string {
  return `${values.map(csvField).join(',')}\r\n`;
}
