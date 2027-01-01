import { expect, it, vi } from "vitest";
import { encodePhoto } from "./photo-quality";

const photo = (size: number, type = "image/jpeg") => ({ size, type }) as Blob;

it("usa qualidade alta e só a reduz quando a foto passa do limite", async () => {
  const small = vi.fn(async () => photo(1000));
  await encodePhoto(small);
  expect(small.mock.calls).toEqual([[0.95]]);

  const large = vi.fn(async () => photo(6 * 1024 * 1024));
  await encodePhoto(large);
  expect(large.mock.calls).toEqual([[0.95], [0.9]]);

  const png = vi.fn(async () => photo(6 * 1024 * 1024, "image/png"));
  await encodePhoto(png);
  expect(png).toHaveBeenCalledOnce();
});
