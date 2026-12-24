# Money, tables and charts

A wrong label on a right number is a financial defect. Read the code that makes the figure before you name, move or compare it. Never change a calculation to make two screens agree: report it.

## Meaning

- Keep these apart: booked value, completed work, money received, money refunded, fees, expenses, cash left over, profit.
- Cash left over is not profit. Money that is unresolved is not unpaid. Unknown is shown as unknown, never as 0.
- A comparison names both periods and compares equal lengths. If it cannot, leave it out or say so.
- Never add two currencies.
- Missing fees, missing tax and incomplete expenses are stated beside the total they affect, always visible.
- A real zero is information. Keep it.

## Tables

- Amounts right-aligned, tabular figures, the same decimals in a column. Currency once, unless it varies.
- The normal state gets no badge. Mark what needs a person: failed, refunded, unresolved.
- Date and name lead the row. Each fact appears once in it.

## Charts

- Draw one only when the shape answers a question that the number does not. No empty ring, flat sparkline or decorative progress bar.
- Straight lines, square marks, a visible mark for a single point, a gap where data is missing.
- One colour per meaning on every related view: use the data colours in `components/ui/data-tone.ts`.
- Exact values can be reached by press and keyboard, not by hover alone.
