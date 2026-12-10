"use client";

import {
	scanImageData,
	type ZBarSymbol,
	ZBarSymbolType,
} from "@undecaf/zbar-wasm";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
	createScanSession,
	registerDetection,
	registerMiss,
	type ScanSessionConfig,
	type ScanSessionState,
} from "./scan-session";

export type ScanArea = {
	left: string;
	right: string;
	top: string;
	bottom: string;
};

// A band, not a square: an EAN-13 needs its full width in frame to decode.
// Exported as the default so a viewfinder overlay can line up a visible
// frame exactly with the region actually decoded, even when a caller
// overrides only part of it via `scanArea`.
export const DEFAULT_SCAN_AREA: ScanArea = {
	left: "10%",
	right: "10%",
	top: "37.5%",
	bottom: "37.5%",
};

export type BarcodeCameraStatus =
	| "idle"
	| "starting"
	| "running"
	| "permission-denied"
	| "no-camera"
	| "error";

// Only EAN-13 by default — the format this hook has actually been tuned and
// tested against. Pass `formats` to read others.
export const DEFAULT_FORMATS: ZBarSymbolType[] = [ZBarSymbolType.ZBAR_EAN13];

export type UseBarcodeCameraOptions = {
	enabled: boolean;
	onScan: (code: string) => void;
	// Merged over DEFAULT_SCAN_AREA — pass only the sides you want to change.
	// Values are percentages of the viewport, e.g. "10%".
	scanArea?: Partial<ScanArea>;
	// Replaces DEFAULT_FORMATS entirely (not merged).
	formats?: ZBarSymbolType[];
	// Minimum time between two decodes; 0 decodes every frame. Higher values
	// use less CPU at the cost of slower lock-on.
	decodeIntervalMs?: number;
} & Partial<ScanSessionConfig>;

export type UseBarcodeCameraResult = {
	containerRef: RefObject<HTMLDivElement | null>;
	status: BarcodeCameraStatus;
	// The area actually in effect (defaults merged with any override) — read
	// this back to draw a visible frame that always matches the real decode
	// region instead of hardcoding it a second time.
	scanArea: ScanArea;
};

type Region = { sx: number; sy: number; sw: number; sh: number };

// getUserMedia reports permission/device failures as a DOMException.
export function classifyError(err: unknown): BarcodeCameraStatus {
	const name = (err as { name?: string } | null)?.name;
	if (name === "NotAllowedError" || name === "PermissionDeniedError") {
		return "permission-denied";
	}
	if (name === "NotFoundError" || name === "DevicesNotFoundError") {
		return "no-camera";
	}
	return "error";
}

// Maps the on-screen scan area (percentages of the container) to pixels of the
// video frame, accounting for the object-fit: cover crop.
export function frameRegion(
	area: ScanArea,
	container: { width: number; height: number },
	frame: { width: number; height: number },
): Region {
	const fraction = (value: string) => Number.parseFloat(value) / 100;
	const scale = Math.max(
		container.width / frame.width,
		container.height / frame.height,
	);
	const offsetX = (frame.width * scale - container.width) / 2;
	const offsetY = (frame.height * scale - container.height) / 2;
	const left = fraction(area.left) * container.width;
	const right = fraction(area.right) * container.width;
	const top = fraction(area.top) * container.height;
	const bottom = fraction(area.bottom) * container.height;
	const sx = Math.max(0, Math.round((left + offsetX) / scale));
	const sy = Math.max(0, Math.round((top + offsetY) / scale));
	const ex = Math.min(
		frame.width,
		Math.round((container.width - right + offsetX) / scale),
	);
	const ey = Math.min(
		frame.height,
		Math.round((container.height - bottom + offsetY) / scale),
	);
	return { sx, sy, sw: Math.max(1, ex - sx), sh: Math.max(1, ey - sy) };
}

// zbar reports the symbol type as an enum value, not as a format name.
export function pickCode(
	symbols: ZBarSymbol[],
	formats: ZBarSymbolType[],
): string | undefined {
	return symbols.find((symbol) => formats.includes(symbol.type))?.decode();
}

// Time left before the next decode so the loop spends at most one decode per
// interval instead of running flat out.
export function nextDecodeDelayMs(
	intervalMs: number,
	elapsedMs: number,
): number {
	return Math.max(0, intervalMs - elapsedMs);
}

// Draws the camera into the container and decodes the scan area with zbar
// (wasm). The dedupe rule itself (scan-session.ts) stays pure: a decoded code
// feeds it a detection, a frame without one feeds it a miss — the session only
// treats the item as gone once that absence is sustained, tolerating
// frame-to-frame decode noise.
export function useBarcodeCamera({
	enabled,
	onScan,
	scanArea,
	formats = DEFAULT_FORMATS,
	decodeIntervalMs = 0,
	dedupeWindowMs,
	missingGraceMs,
	codeChangeConfirmMs,
}: UseBarcodeCameraOptions): UseBarcodeCameraResult {
	const containerRef = useRef<HTMLDivElement>(null);
	const [status, setStatus] = useState<BarcodeCameraStatus>("idle");
	const onScanRef = useRef(onScan);
	onScanRef.current = onScan;

	const effectiveArea: ScanArea = { ...DEFAULT_SCAN_AREA, ...scanArea };
	const { left, right, top, bottom } = effectiveArea;
	// Content, not identity: a new-but-equal array literal passed in on every
	// render must not restart the camera.
	const formatsKey = JSON.stringify(formats);

	// biome-ignore lint/correctness/useExhaustiveDependencies: formatsKey replaces formats in the deps list below (see comment above)
	useEffect(() => {
		const container = containerRef.current;
		if (!enabled || !container) {
			setStatus("idle");
			return;
		}

		let session: ScanSessionState = createScanSession({
			dedupeWindowMs,
			missingGraceMs,
			codeChangeConfirmMs,
		});
		let cancelled = false;
		let stream: MediaStream | null = null;
		let frameHandle = 0;
		let timerHandle = 0;
		setStatus("starting");

		const video = document.createElement("video");
		video.setAttribute("playsinline", "");
		video.muted = true;
		video.autoplay = true;
		Object.assign(video.style, {
			position: "absolute",
			inset: "0",
			width: "100%",
			height: "100%",
			objectFit: "cover",
		});
		container.prepend(video);

		const canvas = document.createElement("canvas");
		const context = canvas.getContext("2d", { willReadFrequently: true });
		const area = { left, right, top, bottom };

		function scheduleNext(delayMs: number) {
			if (delayMs <= 0) {
				frameHandle = requestAnimationFrame(loop);
				return;
			}
			timerHandle = window.setTimeout(() => {
				frameHandle = requestAnimationFrame(loop);
			}, delayMs);
		}

		async function loop() {
			if (cancelled) return;
			const loopStarted = performance.now();
			if (
				!document.hidden &&
				context &&
				video.readyState >= 2 &&
				video.videoWidth > 0
			) {
				const rect = container?.getBoundingClientRect();
				const region = frameRegion(
					area,
					{ width: rect?.width ?? 0, height: rect?.height ?? 0 },
					{ width: video.videoWidth, height: video.videoHeight },
				);
				canvas.width = region.sw;
				canvas.height = region.sh;
				context.drawImage(
					video,
					region.sx,
					region.sy,
					region.sw,
					region.sh,
					0,
					0,
					region.sw,
					region.sh,
				);
				let symbols: ZBarSymbol[] = [];
				try {
					symbols = await scanImageData(
						context.getImageData(0, 0, region.sw, region.sh),
					);
				} catch {
					// A failed decode is just a frame without a code.
				}
				if (cancelled) return;
				const code = pickCode(symbols, formats);
				if (code) {
					const result = registerDetection(session, code, Date.now());
					session = result.session;
					if (result.accept) onScanRef.current(code);
				} else {
					session = registerMiss(session, Date.now());
				}
			}
			scheduleNext(
				nextDecodeDelayMs(decodeIntervalMs, performance.now() - loopStarted),
			);
		}

		navigator.mediaDevices
			.getUserMedia({
				video: {
					facingMode: "environment",
					width: { ideal: 1920 },
					height: { ideal: 1080 },
				},
			})
			.then(async (media) => {
				if (cancelled) {
					for (const track of media.getTracks()) track.stop();
					return;
				}
				stream = media;
				video.srcObject = media;
				await video.play();
				if (cancelled) return;
				setStatus("running");
				frameHandle = requestAnimationFrame(loop);
			})
			.catch((err: unknown) => {
				if (!cancelled) setStatus(classifyError(err));
			});

		return () => {
			cancelled = true;
			cancelAnimationFrame(frameHandle);
			clearTimeout(timerHandle);
			if (stream) for (const track of stream.getTracks()) track.stop();
			video.srcObject = null;
			video.remove();
		};
	}, [
		enabled,
		left,
		right,
		top,
		bottom,
		formatsKey,
		decodeIntervalMs,
		dedupeWindowMs,
		missingGraceMs,
		codeChangeConfirmMs,
	]);

	return { containerRef, status, scanArea: effectiveArea };
}
