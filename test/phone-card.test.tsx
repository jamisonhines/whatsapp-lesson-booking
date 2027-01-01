// @vitest-environment jsdom
// The Settings tab's "On your phone" card.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PhoneLink } from "../src/phone";
import { PhoneCard } from "../ui/PhoneCard";

afterEach(cleanup);
const open = (answer: PhoneLink | Error) => render(<PhoneCard rpc={{ call: vi.fn(async () => { if (answer instanceof Error) throw answer; return answer; }) } as never} />);
const URL_ = "https://someone.example.com/api/v1/plugins/lessons/http/phone";

test("a QR code and Copy link", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  open({ url: URL_ });
  const qr = await screen.findByRole("img", { name: "QR code with the link" });
  expect(qr.querySelector("path")!.getAttribute("d")!.length).toBeGreaterThan(1000);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(URL_);
});
test("without remote access it says how to turn it on", async () => {
  open({ url: null, why: "off" });
  expect(await screen.findByText(/Turn on Remote access/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
test("no answer from bb says so", async () => {
  open(new Error("no"));
  expect(await screen.findByText(/Couldn't get your link/)).toBeTruthy();
});
