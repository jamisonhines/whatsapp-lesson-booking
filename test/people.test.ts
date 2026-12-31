import { describe, expect, test, vi } from "vitest";
import type { PersonRow } from "../src/chat";
import type { Booking } from "../src/booking";
import type { Instructor } from "../src/instructors";
import { findPeople, fold, mergePeople, PeopleList, readNote, tagPeople, type MacPeople } from "../src/people";

const T0 = "2026-12-01T10:00:00.000Z";
const T1 = "2026-12-02T10:00:00.000Z";
const T2 = "2026-12-03T10:00:00.000Z";

const row = (phone: string, name: string | null, nameKind: PersonRow["nameKind"], lastAt: string | null): PersonRow => ({ phone, name, nameKind, lastAt });
const ok = (mac: string, ...people: PersonRow[]): MacPeople => ({ mac, read: { people, dropped: 0, noNumber: 0 }, error: null });
const bad = (mac: string, error: string): MacPeople => ({ mac, read: null, error });
const names = (people: PersonRow[]) => people.map((p) => p.name);

describe("merge", () => {
  test("two Macs: one row per phone, newest date, best name kind", () =>
    expect(mergePeople([ok("Air", row("999111222", "Ana", "push", T1)), ok("Pro", row("999111222", "Ana B", "saved", T0))])).toEqual([
      row("999111222", "Ana B", "saved", T1),
    ]));
  test("a tie in kind goes to the Mac with the newer copy", () => {
    const air = ok("Air", row("999111222", "Ana Old", "push", T0));
    const pro = ok("Pro", row("999111222", "Ana New", "push", T1));
    expect(names(mergePeople([air, pro]))).toEqual(["Ana New"]);
    expect(names(mergePeople([pro, air]))).toEqual(["Ana New"]);
  });
  test("a dated copy beats one with no date; newest first, no date last; failed Macs add nothing", () => {
    const merged = mergePeople([
      ok("Air", row("999000001", "No Date", "push", null), row("999000002", "Older", "push", T0), row("999000003", "Twin", "push", null)),
      ok("Pro", row("999000004", "Newer", "push", T2), row("999000003", "Twin Dated", "push", T1)),
      bad("Mini", "asleep"),
    ]);
    expect(names(merged)).toEqual(["Newer", "Twin Dated", "Older", "No Date"]);
  });
});

describe("search", () => {
  test("accents and case are ignored, every word must start a word", () => {
    const people = [row("999000001", "Ána Bera", "saved", T0)];
    expect(fold("Ána BERA")).toBe("ana bera");
    expect(names(findPeople(people, "ANA be"))).toEqual(["Ána Bera"]);
    expect(findPeople(people, "na")).toEqual([]);
    expect(findPeople(people, "ana zz")).toEqual([]);
  });
  test("digits: signs ignored, three or more", () => {
    const people = [row("999111222", "Ana", "saved", T0), row("999333444", null, "number", T1)];
    expect(names(findPeople(people, "+999 11"))).toEqual(["Ana"]);
    expect(names(findPeople(people, "(333)-4"))).toEqual([null]);
    expect(findPeople(people, "99")).toEqual([]);
    expect(names(findPeople(people, "Ana"))).toEqual(["Ana"]);
    expect(findPeople(people, "a999")).toEqual([]);
  });
  test("first-word matches come before other matches, then numbers", () => {
    const people = [
      row("999555000", "Zed", "saved", T2),
      row("999000002", "Bo 555", "saved", T2),
      row("999000003", "555 Club", "saved", T0),
      row("999000004", "555 Team", "saved", T1),
      row("999000005", "Cy 555", "saved", null),
    ];
    expect(names(findPeople(people, "555"))).toEqual(["555 Team", "555 Club", "Bo 555", "Cy 555", "Zed"]);
    expect(names(findPeople(people, "555", 2))).toEqual(["555 Team", "555 Club"]);
  });
  test("empty search is the newest 12, any other search gives 20 at most", () => {
    const people = Array.from({ length: 25 }, (_, i) => row(`9990000${10 + i}`, `Ana ${i}`, "saved", `2026-12-${10 + i}T10:00:00.000Z`));
    for (const q of ["", "   "]) {
      const found = findPeople(people, q);
      expect(found).toHaveLength(12);
      expect(found[0].name).toBe("Ana 24");
      expect(found[11].name).toBe("Ana 13");
    }
    expect(findPeople(people, "ana")).toHaveLength(20);
    expect(findPeople(people, "", 10)).toHaveLength(10);
  });
});

describe("notes", () => {
  test("notes: all failed, one failed, none", () => {
    expect(readNote([ok("Air"), ok("Pro")])).toBeNull();
    expect(readNote([bad("Air", "asleep"), bad("Pro", "no access")])).toBe("Couldn't read WhatsApp on the Air or the Pro (asleep).");
    expect(readNote([bad("Air", "asleep")])).toBe("Couldn't read WhatsApp on the Air (asleep).");
    expect(readNote([ok("Air"), bad("Pro", "asleep")])).toBe("Only the Air's chats are shown (the Pro couldn't be read).");
    expect(readNote([ok("Air"), bad("Pro", "asleep"), bad("Mini", "asleep")])).toBe("Only the Air's chats are shown (the Pro and the Mini couldn't be read).");
    expect(readNote([ok("Air"), ok("Pro"), bad("Mini", "asleep")])).toBe("Only the Air and the Pro's chats are shown (the Mini couldn't be read).");
    expect(readNote([{ mac: "Air", read: null, error: null }])).toBe("Couldn't read WhatsApp on the Air (no answer).");
  });
});

describe("the 2-minute list", () => {
  const setup = () => {
    const waiting: { resolve: (r: MacPeople[]) => void; reject: (e: Error) => void }[] = [];
    const clock = { at: 1_000_000 };
    const list = new PeopleList(
      () => new Promise<MacPeople[]>((resolve, reject) => waiting.push({ resolve, reject })),
      () => clock.at,
    );
    /** Lets a queued read start. */
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const answer = async (reads: MacPeople[] = [ok("Air", row("999111222", "Ana", "saved", T0))]) => {
      await tick();
      waiting[waiting.length - 1].resolve(reads);
    };
    return { list, clock, waiting, tick, answer };
  };

  test("one read in flight: two gets, one read", async () => {
    const { list, waiting, answer } = setup();
    const both = [list.get("Air"), list.get("Air")];
    await answer([ok("Air", row("999111222", "Ana", "saved", T0)), bad("Pro", "asleep")]);
    const [a, b] = await Promise.all(both);
    expect(waiting).toHaveLength(1);
    expect(a).toEqual(b);
    expect(a).toEqual({
      people: [row("999111222", "Ana", "saved", T0)],
      note: "Only the Air's chats are shown (the Pro couldn't be read).",
      counts: [{ mac: "Air", rows: 1, error: false }, { mac: "Pro", rows: 0, error: true }],
    });
  });

  test("the list is kept 2 minutes, then read again; a new key reads again", async () => {
    const { list, clock, waiting, answer } = setup();
    const get = async (key: string) => {
      const got = list.get(key);
      await answer();
      return got;
    };
    await get("Air");
    clock.at += 119_999;
    await list.get("Air");
    expect(waiting).toHaveLength(1);
    clock.at += 1;
    await get("Air");
    expect(waiting).toHaveLength(2);
    await get("Air, Pro");
    expect(waiting).toHaveLength(3);
  });

  test("a new key waits for the read in flight, then reads again", async () => {
    const { list, waiting, tick, answer } = setup();
    const first = list.get("Air");
    const second = list.get("Pro");
    await tick();
    expect(waiting).toHaveLength(1);
    await answer([ok("Air")]);
    await first;
    await answer([ok("Pro")]);
    expect((await second).counts).toEqual([{ mac: "Pro", rows: 0, error: false }]);
    await list.get("Pro");
    expect(waiting).toHaveLength(2);
  });

  test("a read where every Mac failed is not kept", async () => {
    const { list, waiting, answer } = setup();
    const first = list.get("Air");
    await answer([bad("Air", "asleep")]);
    expect((await first).note).toBe("Couldn't read WhatsApp on the Air (asleep).");
    const second = list.get("Air");
    await answer();
    expect((await second).note).toBeNull();
    expect(waiting).toHaveLength(2);
  });

  test("a read that throws is not kept", async () => {
    const { list, waiting, tick, answer } = setup();
    const first = list.get("Air");
    await tick();
    waiting[0].reject(new Error("boom"));
    await expect(first).rejects.toThrow("boom");
    const second = list.get("Air");
    await answer();
    expect((await second).people).toHaveLength(1);
  });

  const kept = (list: PeopleList) => (list as unknown as { kept: unknown }).kept;

  test("an expired or other-key list is released at once, even if the next read fails", async () => {
    for (const change of ["expired", "key"] as const) {
      const { list, clock, waiting, tick, answer } = setup();
      const first = list.get("Air");
      await answer();
      await first;
      if (change === "expired") clock.at += 120_000;
      const second = list.get(change === "key" ? "Pro" : "Air");
      expect(kept(list)).toBeNull();
      await tick();
      waiting[1].reject(new Error("boom"));
      await expect(second).rejects.toThrow("boom");
      expect(kept(list)).toBeNull();
    }
  });

  test("the list is released after 2 minutes with no further get", async () => {
    vi.useFakeTimers();
    try {
      const list = new PeopleList(async () => [ok("Air", row("999111222", "Ana", "saved", T0))], Date.now);
      await list.get("Air");
      await vi.advanceTimersByTimeAsync(119_999);
      expect(kept(list)).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(kept(list)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("drop forgets a kept list", async () => {
    const { list, waiting, answer } = setup();
    const first = list.get("Air");
    await answer();
    await first;
    list.drop();
    const second = list.get("Air");
    await answer();
    await second;
    expect(waiting).toHaveLength(2);
  });

  test("drop during a read: never two reads at once, the next get has the second read", async () => {
    let running = 0;
    let most = 0;
    const waiting: ((r: MacPeople[]) => void)[] = [];
    const list = new PeopleList(async () => {
      most = Math.max(most, ++running);
      const reads = await new Promise<MacPeople[]>((resolve) => waiting.push(resolve));
      running--;
      return reads;
    }, () => 0);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const answer = async (name: string) => {
      await tick();
      waiting[waiting.length - 1]([ok("Air", row("999111222", name, "saved", T0))]);
    };
    const first = list.get("Air");
    await tick();
    list.drop();
    const second = list.get("Air");
    await tick();
    expect(waiting).toHaveLength(1);
    await answer("Old");
    expect(names((await first).people)).toEqual(["Old"]);
    await answer("New");
    expect(names((await second).people)).toEqual(["New"]);
    expect(most).toBe(1);
    expect(names((await list.get("Air")).people)).toEqual(["New"]);
    expect(waiting).toHaveLength(2);
  });

  test("a read dropped while running is not kept", async () => {
    const { list, waiting, tick, answer } = setup();
    const first = list.get("Air");
    await tick();
    list.drop();
    await answer();
    await first;
    const second = list.get("Air");
    await answer();
    await second;
    expect(waiting).toHaveLength(2);
  });
});

/** Only the fields tagPeople reads. */
const booking = (id: string, o: { whatsapp?: string | null; guests?: (string | null)[]; past?: (string | null)[]; dates?: (string | null)[]; sample?: boolean } = {}): Booking =>
  ({
    id,
    client: `Client ${id}`,
    whatsapp: o.whatsapp ?? null,
    guests: (o.guests ?? []).map((w, i) => ({ id: `g${i + 1}`, name: `Guest ${i + 1}`, whatsapp: w, level: null })),
    past_guests: (o.past ?? []).map((w, i) => ({ id: `g${i + 9}`, name: `Past ${i + 1}`, whatsapp: w })),
    slots: (o.dates ?? []).map((date, i) => ({ id: `l${i + 1}`, date })),
    sample: o.sample ?? false,
  }) as unknown as Booking;
const teacher = (id: string, whatsapp: string | null, sample = false): Instructor => ({ id, name: `Teacher ${id}`, percent: null, sample, whatsapp, google: null, their_calendar: null });

describe("tags", () => {
  test("tags: on a booking (guest or past guest, by digits), samples left out, newest 3", () => {
    const people = [row("999555010101", "Ana Bera", "saved", T1), row("999555010202", null, "number", T0)];
    const bookings = [
      booking("lead-a", { whatsapp: "+999 555 010 101", guests: ["+999 555 010 101"], dates: ["2027-01-10", null] }),
      booking("guest-b", { guests: ["+999 555 000 000", "00999555010101"], dates: ["2027-02-01"] }),
      booking("past-c", { past: ["+999-555-010-101"], dates: [] }),
      booking("old-d", { whatsapp: "+999555010101", dates: ["2026-12-01", "2027-01-20"] }),
      booking("sample-e", { whatsapp: "+999555010101", dates: ["2027-03-01"], sample: true }),
      booking("other-f", { whatsapp: "+999555019999", dates: ["2027-04-01"] }),
    ];
    const [ana, unknown] = tagPeople(people, bookings, [teacher("nino", "+999 555 010 202")]);
    expect(ana).toEqual({
      name: "Ana Bera",
      nameKind: "saved",
      phone: "+999555010101",
      lastAt: T1,
      bookings: [
        { id: "guest-b", client: "Client guest-b" },
        { id: "old-d", client: "Client old-d" },
        { id: "lead-a", client: "Client lead-a" },
      ],
      instructor: null,
      onThis: false,
    });
    expect(unknown).toMatchObject({ phone: "+999555010202", bookings: [], instructor: { id: "nino", name: "Teacher nino" }, onThis: false });
  });
  test("tags: no dated lesson goes last, ties by id", () => {
    const people = [row("999555010101", "Ana", "saved", T1)];
    const bookings = [booking("z-none", { whatsapp: "+999555010101" }), booking("b-same", { whatsapp: "+999555010101", dates: ["2027-01-10"] }), booking("a-same", { whatsapp: "+999555010101", dates: ["2027-01-10"] })];
    expect(tagPeople(people, bookings, [])[0].bookings.map((b) => b.id)).toEqual(["a-same", "b-same", "z-none"]);
  });
  test("tags: a sample instructor never counts", () => {
    const people = [row("999555010202", "Nino", "saved", T0)];
    expect(tagPeople(people, [], [teacher("sample", "+999555010202", true)])[0].instructor).toBeNull();
    expect(tagPeople(people, [], [teacher("sample", "+999555010202", true), teacher("nino", "+999555010202")])[0].instructor).toEqual({ id: "nino", name: "Teacher nino" });
  });
  test("tags: on this booking", () => {
    const people = [row("999555010101", "Ana", "saved", T1), row("999555010202", "Ben", "saved", T0), row("999555010303", "Cy", "saved", T0)];
    const bookings = [booking("this-a", { whatsapp: "+999555010101", guests: ["+999555010101", "+999 555 010 202"], past: ["+999555010303"] })];
    const tagged = tagPeople(people, bookings, [], "this-a");
    expect(tagged.map((p) => p.onThis)).toEqual([true, true, false]);
    // The past guest is still on the booking's list of bookings, just not on it now.
    expect(tagged[2].bookings).toEqual([{ id: "this-a", client: "Client this-a" }]);
    expect(tagPeople(people, bookings, []).map((p) => p.onThis)).toEqual([false, false, false]);
  });
});
