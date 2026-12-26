// The strip above both views: lessons with no date or no time yet, so they
// are never out of sight. Each name opens that booking's chat.
import { Fragment } from "react";
import type { Unplaced as Item } from "../src/free";
import { dayText } from "../src/calendar";

export function Unplaced({ items, onOpen }: { items: Item[]; onOpen: (bookingId: string) => void }) {
  if (items.length === 0) return null;
  const anyFar = items.some((i) => i.far === true);
  const noDate = items.every((i) => i.date === null);
  const noTime = items.every((i) => i.date !== null);
  const what = noDate ? "no date" : noTime ? "no time" : "no date or time";
  const head = anyFar
    ? `${items.length === 1 ? "1 lesson is" : `${items.length} lessons are`} not on the calendar: `
    : items.length === 1
      ? `1 lesson has ${what} yet: `
      : `${items.length} lessons have ${what} yet: `;
  const detail = (i: Item) => {
    if (i.far === true && i.date !== null) return `, ${Number(i.date.slice(8))} ${new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(`${i.date}T00:00:00Z`))} ${i.date.slice(0, 4)}: check the year`;
    if (i.date !== null) return anyFar ? `, ${dayText(i.date)}, no time` : `, ${dayText(i.date)}`;
    return anyFar ? ", no date" : "";
  };
  return (
    <div role="status" className="checkline mx-3">
      {head}
      {items.map((i, n) => (
        <Fragment key={`${i.bookingId}-${i.lessonId}`}>
          {n > 0 ? ", " : null}
          <button type="button" onClick={() => onOpen(i.bookingId)} className="min-h-10 font-semibold underline-offset-2 hover:underline">
            {`${i.client} (${i.sport}${detail(i)})`}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
