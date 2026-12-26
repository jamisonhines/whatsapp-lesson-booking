import { describe, expect, test } from "vitest";
import { addInstructor, formatInstructors, parseInstructors, percentFor, setDefaultPercent, setInstructor, type InstructorBook } from "../src/instructors";

const empty = (): InstructorBook => ({ default_percent: 20, instructors: [] });

describe("instructors file", () => {
  test("a missing or empty file is the default 20 with nobody", () => {
    expect(parseInstructors("")).toEqual({ book: empty(), problems: [] });
    expect(parseInstructors("\n  \n")).toEqual({ book: empty(), problems: [] });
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
    expect(parseInstructors(md)).toEqual({ book, problems: [] });
  });

  test("bad values are left out or replaced, each with a plain line", () => {
    const { book, problems } = parseInstructors(
      "---\ndefault_percent: 140\ninstructors:\n  - {id: giorgi, name: Giorgi, percent: 200}\n  - {id: giorgi, name: Other}\n  - {name: No id}\n---\n",
    );
    expect(book).toEqual({ default_percent: 20, instructors: [{ id: "giorgi", name: "Giorgi", percent: null, sample: false }] });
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
    expect(b.book.instructors[1]).toEqual({ id: "giorgi-2", name: "Giorgi", percent: null, sample: false });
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
