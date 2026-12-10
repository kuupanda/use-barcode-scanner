// @vitest-environment node
import { readFileSync } from "node:fs";
import { scanImageData } from "@undecaf/zbar-wasm";
import { decode } from "jpeg-js";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORMATS, pickCode } from "../src/use-barcode-camera";

// Real small EAN-13 labels (privacy-masked) that the previous decoder missed.
const FIXTURES = [
	{ file: "tests/fixtures/ean13-3760371480005.jpeg", code: "3760371480005" },
	{ file: "tests/fixtures/ean13-3760371480197.jpeg", code: "3760371480197" },
];

describe("decoding real label photos", () => {
	it.each(FIXTURES)("decodes $code", async ({ file, code }) => {
		const { data, width, height } = decode(readFileSync(file), {
			useTArray: true,
		});
		const image = {
			data: new Uint8ClampedArray(data),
			width,
			height,
			colorSpace: "srgb",
		} as ImageData;

		const symbols = await scanImageData(image);

		expect(pickCode(symbols, DEFAULT_FORMATS)).toBe(code);
	});
});
