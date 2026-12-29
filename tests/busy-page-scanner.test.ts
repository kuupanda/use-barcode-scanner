import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBarcodeScanner } from "../src/use-barcode-scanner";

interface TimedKey {
	key: string;
	code: string;
	pressedAtMs: number;
	handledAtMs: number;
}

// Measured on a POS page re-rendering on every digit (Chrome, CPU 6x):
// keys pressed under 1 ms apart reached the handler 160-245 ms apart.
const PRESSED_DELTAS = [
	0, 0.4, 0.2, 0, 0.1, 0.2, 0.1, 0, 0.1, 0.1, 0.1, 0.1, 0.1,
];
const HANDLED_DELTAS = [
	0, 244.4, 188.6, 187.4, 174.3, 217.1, 227.7, 169.9, 219.4, 160.5, 205.2,
	179.7, 178.3,
];
const BARCODE = "3770020619007";

function blockedPageBurst(): TimedKey[] {
	let pressedAtMs = 1_000_000;
	let handledAtMs = 1_000_000;
	const digits = [...BARCODE].map((digit, index) => {
		pressedAtMs += PRESSED_DELTAS[index];
		handledAtMs += HANDLED_DELTAS[index];
		return { key: digit, code: `Digit${digit}`, pressedAtMs, handledAtMs };
	});
	return [
		...digits,
		{
			key: "Enter",
			code: "Enter",
			pressedAtMs: pressedAtMs + 2,
			handledAtMs: handledAtMs + 180,
		},
	];
}

function dispatchTimedKey({ key, code, pressedAtMs, handledAtMs }: TimedKey) {
	vi.setSystemTime(handledAtMs);
	const event = new KeyboardEvent("keydown", { key, code, cancelable: true });
	Object.defineProperty(event, "timeStamp", { value: pressedAtMs });
	window.dispatchEvent(event);
}

describe("useBarcodeScanner on a page blocked between keystrokes", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("delivers the full code when a fast burst is handled late", () => {
		const onScan = vi.fn();
		renderHook(() => useBarcodeScanner({ enabled: true, onScan }));

		for (const key of blockedPageBurst()) dispatchTimedKey(key);

		expect(onScan).toHaveBeenCalledTimes(1);
		expect(onScan).toHaveBeenCalledWith(BARCODE);
	});

	it("ignores human-paced typing handled all at once after a block", () => {
		const onScan = vi.fn();
		renderHook(() => useBarcodeScanner({ enabled: true, onScan }));

		const humanKeys = [..."12345", "Enter"].map((key, index) => ({
			key,
			code: key === "Enter" ? "Enter" : `Digit${key}`,
			pressedAtMs: 1_000_000 + index * 200,
			handledAtMs: 1_002_000 + index,
		}));
		for (const key of humanKeys) dispatchTimedKey(key);

		expect(onScan).not.toHaveBeenCalled();
	});
});
