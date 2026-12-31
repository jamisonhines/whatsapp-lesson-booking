import { describe, expect, test } from "vitest";
import { addInstructor, formatInstructors, instructorName, parseInstructors, percentFor, removeInstructor, setDefaultPercent, setInstructor, type InstructorBook } from "../src/instructors";

const empty = (): InstructorBook => ({ default_percent: 20, instructors: [] });

describe("instructors file", () => {
  test("a missing or empty file is the default 20 with nobody", () => {
    expect(parseInstructors("")).toEqual({ book: empty(), problems: [], numberProblems: [] });
    expect(parseInstructors("\n  \n")).toEqual({ book: empty(), problems: [], numberProblems: [] });
  });

  test("what is written reads back, with a short body saying how to change it", () => {
    let { book } = addInstructor(empty(), "Giorgi");
    ({ book } = addInstructor(book, "Nika: B"));
    book = setInstructor(setDefaultPercent(book, 25), "giorgi", { percent: 15 });
    book.instructors[1].sample = true;
    const md = formatInstructors(book);
    expect(md).toMatch(/^---\n/);
    expect(md).toContain("\n# Instructors\n");
    expect(md).toContain("bb lessons instructor");
    expect(parseInstructors(md)).toEqual({ book, problems: [], numberProblems: [] });
  });

  test("bad values are left out or replaced, each with a plain line", () => {
    const { book, problems } = parseInstructors(
      "---\ndefault_percent: 140\ninstructors:\n  - {id: giorgi, name: Giorgi, percent: 200}\n  - {id: giorgi, name: Other}\n  - {name: No id}\n---\n",
    );
    expect(book).toEqual({ default_percent: 20, instructors: [{ id: "giorgi", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null }] });
    expect(problems).toHaveLength(4);
  });

  test("a file that can't be read is the default, with a problem", () => {
    for (const md of ["no frontmatter", "---\ninstructors: [\n---\n"]) {
      const out = parseInstructors(md);
      expect(out.book).toEqual(empty());
      expect(out.problems).toHaveLength(1);
    }
  });

  test("a second Giorgi gets giorgi-2; a name with no latin letters still gets an id", () => {
    const a = addInstructor(empty(), "Giorgi");
    const b = addInstructor(a.book, " Giorgi ");
    expect([a.id, b.id]).toEqual(["giorgi", "giorgi-2"]);
    expect(b.book.instructors[1]).toEqual({ id: "giorgi-2", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null });
    expect(addInstructor(empty(), "გიორგი").id).toBe("instructor");
    expect(() => addInstructor(empty(), "  ")).toThrow("Give the instructor a name");
  });

  test("percentFor uses the instructor's own, else the default", () => {
    let { book } = addInstructor(empty(), "Giorgi");
    expect(percentFor(book, "giorgi")).toBe(20);
    expect(percentFor(setInstructor(book, "giorgi", { percent: 0 }), "giorgi")).toBe(0);
    book = setInstructor(book, "giorgi", { percent: 30, name: "Giorgi B" });
    expect(book.instructors[0]).toMatchObject({ name: "Giorgi B", percent: 30 });
    expect(percentFor(setInstructor(book, "giorgi", { percent: null }), "giorgi")).toBe(20);
    expect(percentFor(setDefaultPercent(book, 10), "nobody")).toBe(10);
  });

  test("changes are refused in plain words", () => {
    const { book } = addInstructor(empty(), "Giorgi");
    expect(() => setInstructor(book, "nika", { percent: 1 })).toThrow("No instructor nika");
    expect(() => setInstructor(book, "giorgi", { percent: 101 })).toThrow("Commission percent must be from 0 to 100");
    expect(() => setDefaultPercent(book, NaN)).toThrow("Commission percent must be from 0 to 100");
  });
});

describe("adding with a rate", () => {
  test("an own rate is kept; the usual rate or none means they use the usual", () => {
    expect(addInstructor(empty(), "Ivan", 30).book.instructors[0].percent).toBe(30);
    expect(addInstructor(empty(), "Vojta", 20).book.instructors[0].percent).toBeNull();
    expect(addInstructor(empty(), "Nino").book.instructors[0].percent).toBeNull();
    expect(addInstructor(empty(), "Levan", null).book.instructors[0].percent).toBeNull();
  });

  test("a rate outside 0 to 100 is refused", () => {
    expect(() => addInstructor(empty(), "Ivan", 120)).toThrow();
    expect(() => addInstructor(empty(), "Ivan", -1)).toThrow();
  });
});

const NO_CODE = "Add the country code (for example +44).";

describe("instructor WhatsApp numbers", () => {
  test("an instructor's number round-trips; a file without numbers is written unchanged", () => {
    const plain = formatInstructors(addInstructor(empty(), "Giorgi", 30).book);
    expect(plain).not.toContain("whatsapp");
    expect(formatInstructors(parseInstructors(plain).book)).toBe(plain);

    const { book } = addInstructor(empty(), "Giorgi", null, "+999 555 010 100");
    const md = formatInstructors(book);
    expect(md).toContain("whatsapp:");
    expect(parseInstructors(md)).toEqual({ book, problems: [], numberProblems: [] });
    expect(parseInstructors("---\ninstructors:\n  - {id: giorgi, name: Giorgi, whatsapp: '  +999 555 0101  '}\n---\n").book.instructors[0].whatsapp).toBe("+999 555 0101");
    // Typed by hand without quotes, YAML reads a number: it is kept, not lost on the next save.
    expect(parseInstructors("---\ninstructors:\n  - {id: giorgi, name: Giorgi, whatsapp: 999555010100}\n---\n").book.instructors[0].whatsapp).toBe("999555010100");
    for (const typed of ["0999555010", "+999555010100", "00999555010100"]) {
      const { book } = parseInstructors(`---\ninstructors:\n  - {name: No id}\n  - {id: giorgi, name: Giorgi, whatsapp: ${typed}}\n---\n`);
      expect(book.instructors[0].whatsapp).toBe(typed);
      expect(parseInstructors(formatInstructors(book)).book.instructors[0].whatsapp).toBe(typed);
    }
  });

  test("no country code: a problem line, still kept", () => {
    const { book, problems, numberProblems } = parseInstructors("---\ninstructors:\n  - {id: giorgi, name: Giorgi, whatsapp: '0999 555 010'}\n---\n");
    expect(book.instructors[0].whatsapp).toBe("0999 555 010");
    // A list of its own: it is shown, and blocks no change.
    expect(problems).toEqual([]);
    expect(numberProblems).toEqual([`Giorgi's WhatsApp number has no country code. ${NO_CODE}`]);
  });

  test("two instructors with one number: a problem line", () => {
    const { book, numberProblems } = parseInstructors(
      "---\ninstructors:\n  - {id: giorgi, name: Giorgi, whatsapp: '+999 555 0101'}\n  - {id: nika, name: Nika, whatsapp: '00999-555-0101'}\n---\n",
    );
    expect(book.instructors.map((i) => i.whatsapp)).toEqual(["+999 555 0101", "00999-555-0101"]);
    expect(numberProblems).toEqual(["Nika has the same WhatsApp number as Giorgi."]);
  });

  test("add and set save +digits and refuse a number with no country code", () => {
    const added = addInstructor(empty(), "Giorgi", null, "00999 (555) 0101");
    expect(added.book.instructors[0].whatsapp).toBe("+9995550101");
    expect(addInstructor(empty(), "Nika").book.instructors[0].whatsapp).toBeNull();
    const changed = setInstructor(added.book, "giorgi", { whatsapp: "+999 555 0102" });
    expect(changed.instructors[0].whatsapp).toBe("+9995550102");
    expect(setInstructor(changed, "giorgi", { percent: 10 }).instructors[0].whatsapp).toBe("+9995550102");
    expect(setInstructor(changed, "giorgi", { whatsapp: null }).instructors[0].whatsapp).toBeNull();
    const why = `The WhatsApp number has no country code. ${NO_CODE}`;
    expect(() => addInstructor(empty(), "Giorgi", null, "0999 555 010")).toThrow(why);
    expect(() => setInstructor(added.book, "giorgi", { whatsapp: "555 0101" })).toThrow(why);
  });

  test("add and set refuse another instructor's number, which the file would then call a problem", () => {
    const one = addInstructor(empty(), "Giorgi", null, "+999 555 0101").book;
    expect(() => addInstructor(one, "Nika", null, "00999 555 0101")).toThrow("Nika has the same WhatsApp number as Giorgi.");
    const two = addInstructor(one, "Nika").book;
    expect(() => setInstructor(two, "nika", { whatsapp: "+999 555 0101" })).toThrow("Nika has the same WhatsApp number as Giorgi.");
    expect(setInstructor(two, "giorgi", { whatsapp: "+999 555 0101" }).instructors[0].whatsapp).toBe("+9995550101");
  });

  test("an empty or blank number is none", () => {
    const one = addInstructor(empty(), "Giorgi", null, "+999 555 0101").book;
    expect(addInstructor(empty(), "Nika", null, "").book.instructors[0].whatsapp).toBeNull();
    for (const blank of ["", "  "]) expect(setInstructor(one, "giorgi", { whatsapp: blank }).instructors[0].whatsapp).toBeNull();
  });

  test("add and set refuse a number WhatsApp can't open", () => {
    const why = "That isn't a full WhatsApp number. Add the country code and the whole number (for example +44 7700 900123).";
    const one = addInstructor(empty(), "Giorgi").book;
    for (const short of ["+12", "+999999", "+9999999999999999"]) {
      expect(() => addInstructor(empty(), "Nika", null, short)).toThrow(why);
      expect(() => setInstructor(one, "giorgi", { whatsapp: short })).toThrow(why);
    }
  });
});

describe("an instructor's Google address and calendar", () => {
  const NOT_EMAIL = "That isn't an email address.";
  const two = () => addInstructor(addInstructor(empty(), "Nino").book, "Ben").book;
  const read = (fields: string, more = "") => parseInstructors(`---\ninstructors:\n  - {id: nino, name: Nino, ${fields}}\n${more}---\n`);

  test("written only when set, read back the same, and kept through every other change", () => {
    expect(formatInstructors(two())).not.toMatch(/google|their_calendar/);
    let book = setInstructor(two(), "nino", { google: " Nino@Example.com ", their_calendar: " abc@group.calendar.google.com " });
    expect(book.instructors[0]).toMatchObject({ google: "nino@example.com", their_calendar: "abc@group.calendar.google.com" });
    book = setDefaultPercent(setInstructor(setInstructor(book, "nino", { percent: 30, whatsapp: "+999 555 0101", name: "Nino B" }), "ben", { percent: 10 }), 25);
    book = addInstructor(book, "Giorgi").book;
    expect(parseInstructors(formatInstructors(book))).toEqual({ book, problems: [], numberProblems: [] });
    expect(book.instructors[0]).toMatchObject({ google: "nino@example.com", their_calendar: "abc@group.calendar.google.com" });
    for (const none of [null, "", "  "]) expect(setInstructor(book, "nino", { google: none, their_calendar: none }).instructors[0]).toMatchObject({ google: null, their_calendar: null });
  });

  test("a typed one is checked", () => {
    for (const bad of ["nino", "nino@example", "ni no@example.com", "@example.com", `${"n".repeat(109)}@example.com`]) expect(() => setInstructor(two(), "nino", { google: bad }), bad).toThrow(NOT_EMAIL);
    expect(setInstructor(two(), "nino", { google: `${"n".repeat(108)}@example.com` }).instructors[0].google).toHaveLength(120);
    expect(() => setInstructor(two(), "nino", { their_calendar: "My calendar" })).toThrow("That isn't one of your Google calendars.");
    const book = setInstructor(two(), "nino", { google: "nino@example.com" });
    expect(() => setInstructor(book, "ben", { google: "NINO@example.com" })).toThrow("Nino already has that address.");
    expect(setInstructor(book, "nino", { google: "nino@example.com" }).instructors[0].google).toBe("nino@example.com");
  });

  test("a bad one in the file reads as none, says so, blocks nothing and is not lost by another change", () => {
    const { book, problems, numberProblems } = read("google: nino at example, their_calendar: [a, b]");
    expect(book.instructors[0]).toMatchObject({ google: null, their_calendar: null });
    expect(problems).toEqual([]);
    expect(numberProblems).toEqual([
      "Nino's Google address isn't an email address, so it isn't used.",
      "Nino's their_calendar isn't a calendar's id, so it isn't used.",
    ]);
    const after = formatInstructors(setInstructor(book, "nino", { percent: 30 }));
    expect(after).toContain("google: nino at example");
    expect(parseInstructors(after).numberProblems).toHaveLength(2);
    // A new one, or none, takes its place.
    expect(parseInstructors(formatInstructors(setInstructor(book, "nino", { google: "nino@example.com", their_calendar: null }))).numberProblems).toEqual([]);
    expect(formatInstructors(setInstructor(book, "nino", { google: null }))).not.toContain("google:");
  });

  test("one address on two people in the file: a problem line, and both keep it", () => {
    const { book, problems, numberProblems } = read("google: Nino@example.com", "  - {id: ben, name: Ben, google: nino@example.com}\n");
    expect(book.instructors.map((i) => i.google)).toEqual(["nino@example.com", "nino@example.com"]);
    expect([problems, numberProblems]).toEqual([[], ["Ben has the same Google address as Nino."]]);
  });
});

describe("deleting an instructor", () => {
  const two = () => addInstructor(addInstructor(empty(), "Giorgi").book, "Nino").book;

  test("the name stays for their lessons, reads back, and nobody else gets the id", () => {
    const book = removeInstructor(two(), "giorgi");
    expect(book.instructors.map((i) => i.id)).toEqual(["nino"]);
    expect(instructorName(book, "giorgi")).toBe("Giorgi");
    expect(parseInstructors(formatInstructors(book))).toEqual({ book, problems: [], numberProblems: [] });
    expect(addInstructor(book, "Giorgi").id).toBe("giorgi-2");
    // Every other change keeps them.
    expect(setInstructor(setDefaultPercent(book, 10), "nino", { name: "Nina" }).past).toEqual([{ id: "giorgi", name: "Giorgi" }]);
  });
  test("one already deleted can't be deleted again", () => {
    const book = removeInstructor(two(), "giorgi");
    expect(() => removeInstructor(book, "giorgi")).toThrow("No instructor giorgi");
  });
  test("a past instructor that can't be read is a problem; one put back by hand is no longer past", () => {
    expect(parseInstructors("---\npast_instructors:\n  - {id: a}\n---\n").problems).toHaveLength(1);
    expect(parseInstructors("---\npast_instructors: x\n---\n").problems).toHaveLength(1);
    const back = parseInstructors("---\ninstructors:\n  - {id: a, name: Ann}\npast_instructors:\n  - {id: a, name: Old}\n---\n");
    expect(back.book.past).toBeUndefined();
    expect(back.problems).toEqual([]);
  });
});
