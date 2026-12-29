"use client";

import { useEffect, useRef } from "react";

// event.key is translated by the OS keyboard layout (e.g. a French AZERTY
// host turns the scanner's digit row into "&é\"'(§è!çà"); event.code names
// the physical key and is layout-independent, so digits are read from there.
// Both the top digit row and the numpad are covered — some scanners are
// configured to emit numpad codes specifically to sidestep this on AZERTY.
const DIGIT_CODES: Record<string, string> = {
	Digit0: "0",
	Digit1: "1",
	Digit2: "2",
	Digit3: "3",
	Digit4: "4",
	Digit5: "5",
	Digit6: "6",
	Digit7: "7",
	Digit8: "8",
	Digit9: "9",
	Numpad0: "0",
	Numpad1: "1",
	Numpad2: "2",
	Numpad3: "3",
	Numpad4: "4",
	Numpad5: "5",
	Numpad6: "6",
	Numpad7: "7",
	Numpad8: "8",
	Numpad9: "9",
};

const MODIFIER_KEYS = new Set([
	"Shift",
	"Control",
	"Alt",
	"AltGraph",
	"Meta",
	"CapsLock",
]);

export type UseBarcodeScannerOptions = {
	enabled: boolean;
	onScan: (code: string) => void;
	maxIntervalMs?: number;
	minLength?: number;
	// Idle time after which a burst is delivered even without a trailing Enter,
	// for scanners configured with no suffix.
	idleFlushMs?: number;
};

// Captures a HID keyboard-wedge barcode scanner: a fast digit burst
// terminated by Enter, distinguished from human typing by inter-keystroke
// timing. Listens on `window`, so it works regardless of what element has
// focus — exactly how a keyboard-wedge scanner's keystrokes arrive.
export function useBarcodeScanner({
	enabled,
	onScan,
	maxIntervalMs = 100,
	minLength = 5,
	idleFlushMs = 50,
}: UseBarcodeScannerOptions): void {
	const bufferRef = useRef("");
	const lastKeyTimeRef = useRef(0);
	const textChannelRef = useRef(false);

	useEffect(() => {
		bufferRef.current = "";

		if (!enabled) {
			return;
		}

		let idleTimer: ReturnType<typeof setTimeout> | undefined;

		function cancelIdleFlush() {
			clearTimeout(idleTimer);
			idleTimer = undefined;
		}

		function scheduleIdleFlush() {
			cancelIdleFlush();
			idleTimer = setTimeout(() => {
				const code = bufferRef.current;
				bufferRef.current = "";
				if (code.length >= minLength) {
					onScan(code);
				}
			}, idleFlushMs);
		}

		function handleKeyDown(e: KeyboardEvent) {
			// Scanners in a non-US layout press and release Shift between digits.
			if (MODIFIER_KEYS.has(e.key)) {
				return;
			}

			// When the key was pressed, not when a busy page got to handle it.
			const pressedAt = e.timeStamp;
			const elapsed = pressedAt - lastKeyTimeRef.current;
			lastKeyTimeRef.current = pressedAt;

			cancelIdleFlush();

			if (e.key === "Enter") {
				const code = bufferRef.current;
				bufferRef.current = "";
				if (code.length >= minLength && elapsed <= maxIntervalMs) {
					e.preventDefault();
					onScan(code);
				}
				return;
			}

			// Some Android IMEs report every key as "Unidentified" with no code; the
			// digits then arrive only through input events (see handleInput).
			if (e.key === "Unidentified") {
				textChannelRef.current = true;
				if (elapsed > maxIntervalMs) {
					bufferRef.current = "";
				}
				return;
			}

			textChannelRef.current = false;
			const digit = DIGIT_CODES[e.code];
			if (!digit) {
				bufferRef.current = "";
				return;
			}

			bufferRef.current =
				elapsed <= maxIntervalMs ? bufferRef.current + digit : digit;

			if (bufferRef.current.length >= minLength) {
				scheduleIdleFlush();
			}
		}

		// Only used while keydowns are Unidentified, so a normal keyboard-wedge
		// scanner (digits already read from event.code) is never counted twice.
		function handleInput(e: Event) {
			const data = (e as InputEvent).data;
			if (!textChannelRef.current || !data || !/^\d+$/.test(data)) {
				return;
			}
			bufferRef.current += data;
			if (bufferRef.current.length >= minLength) {
				scheduleIdleFlush();
			}
		}

		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("input", handleInput);
		return () => {
			cancelIdleFlush();
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("input", handleInput);
		};
	}, [enabled, onScan, maxIntervalMs, minLength, idleFlushMs]);
}
