import { act, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	classifyError,
	DEFAULT_SCAN_AREA,
	frameRegion,
	nextDecodeDelayMs,
	pickCode,
	type UseBarcodeCameraOptions,
	useBarcodeCamera,
} from "../src/use-barcode-camera";

const mocks = vi.hoisted(() => ({
	scanImageData: vi.fn(),
}));

vi.mock("@undecaf/zbar-wasm", () => ({
	scanImageData: mocks.scanImageData,
	ZBarSymbolType: { ZBAR_EAN13: 13, ZBAR_CODE128: 128 },
}));

const EAN13 = 13;
const CODE128 = 128;
const CODE = "3760123456784";

function symbol(code: string, type = EAN13) {
	return { type, decode: () => code } as never;
}

type HookResult = ReturnType<typeof useBarcodeCamera>;

function TestHarness({
	enabled,
	onScan,
	resultRef,
	...options
}: Omit<UseBarcodeCameraOptions, "enabled" | "onScan"> & {
	enabled: boolean;
	onScan: (code: string) => void;
	resultRef: { current: HookResult | null };
}) {
	const result = useBarcodeCamera({ enabled, onScan, ...options });
	resultRef.current = result;
	return <div ref={result.containerRef} />;
}

const track = { stop: vi.fn() };
const getUserMedia = vi.fn();
const drawImage = vi.fn();
let pendingFrames: FrameRequestCallback[] = [];

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

// Runs the next queued animation frame with zbar reporting `symbols`.
async function runFrame(symbols: unknown[], atMs?: number) {
	if (atMs !== undefined) vi.setSystemTime(atMs);
	mocks.scanImageData.mockResolvedValueOnce(symbols);
	const callback = pendingFrames.shift();
	if (!callback) throw new Error("no frame queued");
	await act(async () => {
		await (callback as unknown as () => Promise<void>)();
	});
}

async function renderRunning(
	options: Partial<Omit<UseBarcodeCameraOptions, "enabled">> = {},
	onScan = vi.fn(),
) {
	const resultRef = { current: null } as { current: HookResult | null };
	const view = render(
		<TestHarness
			enabled={true}
			onScan={onScan}
			resultRef={resultRef}
			{...options}
		/>,
	);
	await flush();
	return { ...view, onScan, resultRef };
}

describe("useBarcodeCamera", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		pendingFrames = [];
		getUserMedia.mockResolvedValue({ getTracks: () => [track] });
		Object.defineProperty(navigator, "mediaDevices", {
			configurable: true,
			value: { getUserMedia },
		});
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			pendingFrames.push(cb);
			return pendingFrames.length;
		});
		vi.stubGlobal("cancelAnimationFrame", () => {
			pendingFrames = [];
		});
		vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue(undefined);
		vi.spyOn(HTMLVideoElement.prototype, "readyState", "get").mockReturnValue(
			4,
		);
		vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(
			1080,
		);
		vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(
			1920,
		);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			drawImage,
			getImageData: vi.fn(() => ({})),
		} as never);
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
			width: 400,
			height: 800,
		} as DOMRect);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("should not start the camera when disabled", () => {
		const resultRef = { current: null } as { current: HookResult | null };
		render(
			<TestHarness enabled={false} onScan={vi.fn()} resultRef={resultRef} />,
		);

		expect(getUserMedia).not.toHaveBeenCalled();
		expect(resultRef.current?.status).toBe("idle");
	});

	it("should ask for the rear camera", async () => {
		await renderRunning();

		expect(getUserMedia).toHaveBeenCalledWith({
			video: expect.objectContaining({ facingMode: "environment" }),
		});
	});

	it("should report running once the camera is playing", async () => {
		const { resultRef } = await renderRunning();

		expect(resultRef.current?.status).toBe("running");
	});

	it("should attach a video element to the container", async () => {
		const { container } = await renderRunning();

		expect(container.querySelector("video")).not.toBeNull();
	});

	it("should decode only a centered horizontal band of the frame", async () => {
		// Several barcodes visible at once (e.g. a sheet of labels) must not
		// all decode — only a code in this band should: 80% width, 25% height.
		// The 1080x1920 frame is shown in 400x800 with cover, so 25px of each
		// side is cropped out of view: sx = (40 + 25) / 0.4167.
		await renderRunning();

		await runFrame([]);

		expect(drawImage).toHaveBeenCalledWith(
			expect.anything(),
			156,
			720,
			768,
			480,
			0,
			0,
			768,
			480,
		);
	});

	it("should accept a custom scanArea, merged over the defaults, and return the effective area used", async () => {
		const { resultRef } = await renderRunning({
			scanArea: { top: "20%", bottom: "20%" },
		});

		expect(resultRef.current?.scanArea).toEqual({
			...DEFAULT_SCAN_AREA,
			top: "20%",
			bottom: "20%",
		});
	});

	it("should default to reading only EAN-13", async () => {
		const { onScan } = await renderRunning();

		await runFrame([symbol("abc", CODE128)]);

		expect(onScan).not.toHaveBeenCalled();
	});

	it("should accept a custom list of formats instead of the EAN-13 default", async () => {
		const { onScan } = await renderRunning({ formats: [CODE128 as never] });

		await runFrame([symbol("abc", CODE128)]);

		expect(onScan).toHaveBeenCalledWith("abc");
	});

	it("should pass custom dedupe tuning through to the scan session", async () => {
		// A shorter missingGraceMs than the 700ms default should let a scan
		// count again sooner after a sustained absence.
		const { onScan } = await renderRunning({ missingGraceMs: 100 });

		await runFrame([symbol(CODE)], 0);
		await runFrame([], 10);
		await runFrame([], 120); // 110ms since the miss streak began — past the custom 100ms grace
		await runFrame([symbol(CODE)], 130);

		expect(onScan).toHaveBeenCalledTimes(2);
	});

	it("should report permission-denied when getUserMedia is denied", async () => {
		getUserMedia.mockRejectedValue({ name: "NotAllowedError" });

		const { resultRef } = await renderRunning();

		expect(resultRef.current?.status).toBe("permission-denied");
	});

	it("should report no-camera when no device is found", async () => {
		getUserMedia.mockRejectedValue({ name: "NotFoundError" });

		const { resultRef } = await renderRunning();

		expect(resultRef.current?.status).toBe("no-camera");
	});

	it("should report a generic error for anything else", async () => {
		getUserMedia.mockRejectedValue({ name: "NotReadableError" });

		const { resultRef } = await renderRunning();

		expect(resultRef.current?.status).toBe("error");
	});

	it("should call onScan for a newly decoded code", async () => {
		const { onScan } = await renderRunning();

		await runFrame([symbol(CODE)]);

		expect(onScan).toHaveBeenCalledWith(CODE);
	});

	it("should not call onScan again for the same code held continuously in frame", async () => {
		const { onScan } = await renderRunning();

		await runFrame([symbol(CODE)]);
		await runFrame([symbol(CODE)]);

		expect(onScan).toHaveBeenCalledTimes(1);
	});

	it("should not call onScan again for a single brief miss while the same item is still in frame", async () => {
		// A lone noisy frame (autofocus hunting, motion blur) must not be
		// mistaken for the item leaving the camera's view.
		const { onScan } = await renderRunning();

		await runFrame([symbol(CODE)], 0);
		await runFrame([], 50);
		await runFrame([symbol(CODE)], 100);

		expect(onScan).toHaveBeenCalledTimes(1);
	});

	it("should call onScan again once the code has been missing continuously past the grace period (jar swapped for an identical one)", async () => {
		const { onScan } = await renderRunning();

		await runFrame([symbol(CODE)], 0);
		await runFrame([], 100);
		await runFrame([], 850);
		await runFrame([symbol(CODE)], 900);

		expect(onScan).toHaveBeenCalledTimes(2);
	});

	it("should treat a failed decode as a frame without a code", async () => {
		const { onScan } = await renderRunning();
		mocks.scanImageData.mockRejectedValueOnce(new Error("boom"));
		const callback = pendingFrames.shift() as unknown as () => Promise<void>;

		await act(async () => {
			await callback();
		});

		expect(onScan).not.toHaveBeenCalled();
		expect(pendingFrames).toHaveLength(1);
	});

	it("should keep looping after every frame", async () => {
		await renderRunning();

		await runFrame([]);

		expect(pendingFrames).toHaveLength(1);
	});

	it("should wait the decode interval before the next frame", async () => {
		await renderRunning({ decodeIntervalMs: 100 });

		await runFrame([]);
		expect(pendingFrames).toHaveLength(0);

		act(() => {
			vi.advanceTimersByTime(100);
		});

		expect(pendingFrames).toHaveLength(1);
	});

	it("should release the camera if torn down before it resolves", async () => {
		// The async getUserMedia can resolve after React (Strict Mode's dev-only
		// mount→cleanup→remount, or any unmount) already tore the effect down.
		const resultRef = { current: null } as { current: HookResult | null };
		const { unmount } = render(
			<TestHarness enabled={true} onScan={vi.fn()} resultRef={resultRef} />,
		);

		unmount();
		await flush();

		expect(track.stop).toHaveBeenCalledTimes(1);
		expect(pendingFrames).toHaveLength(0);
	});

	it("should run a single decode loop under React Strict Mode's dev-only double effect invocation", async () => {
		const resultRef = { current: null } as { current: HookResult | null };
		render(
			<StrictMode>
				<TestHarness enabled={true} onScan={vi.fn()} resultRef={resultRef} />
			</StrictMode>,
		);
		await flush();

		expect(pendingFrames).toHaveLength(1);
	});

	it("should stop the camera and the loop on unmount", async () => {
		const { unmount, container } = await renderRunning();

		unmount();

		expect(track.stop).toHaveBeenCalledTimes(1);
		expect(pendingFrames).toHaveLength(0);
		expect(container.querySelector("video")).toBeNull();
	});
});

describe("classifyError", () => {
	it.each([
		["NotAllowedError", "permission-denied"],
		["PermissionDeniedError", "permission-denied"],
		["NotFoundError", "no-camera"],
		["DevicesNotFoundError", "no-camera"],
		["NotReadableError", "error"],
	])("maps %s to %s", (name, expected) => {
		expect(classifyError({ name })).toBe(expected);
	});

	it("maps a non-error value to error", () => {
		expect(classifyError(null)).toBe("error");
	});
});

describe("frameRegion", () => {
	it("maps the area 1:1 when the container has the frame's aspect ratio", () => {
		const region = frameRegion(
			DEFAULT_SCAN_AREA,
			{ width: 400, height: 800 },
			{ width: 800, height: 1600 },
		);

		expect(region).toEqual({ sx: 80, sy: 600, sw: 640, sh: 400 });
	});

	it("accounts for the cover crop when the container is narrower than the frame", () => {
		// frame 1000x500 shown in 250x500: scale 1, 375px cropped on each side
		const region = frameRegion(
			{ left: "0%", right: "0%", top: "0%", bottom: "0%" },
			{ width: 250, height: 500 },
			{ width: 1000, height: 500 },
		);

		expect(region).toEqual({ sx: 375, sy: 0, sw: 250, sh: 500 });
	});

	it("never returns a region outside the frame", () => {
		const region = frameRegion(
			{ left: "-10%", right: "-10%", top: "0%", bottom: "0%" },
			{ width: 100, height: 100 },
			{ width: 100, height: 100 },
		);

		expect(region.sx).toBe(0);
		expect(region.sx + region.sw).toBeLessThanOrEqual(100);
	});
});

describe("pickCode", () => {
	it("returns the value of a symbol in the wanted formats", () => {
		expect(pickCode([symbol(CODE)], [EAN13 as never])).toBe(CODE);
	});

	it("ignores symbols of other formats", () => {
		expect(
			pickCode([symbol("abc", CODE128)], [EAN13 as never]),
		).toBeUndefined();
	});

	it("returns undefined when nothing was decoded", () => {
		expect(pickCode([], [EAN13 as never])).toBeUndefined();
	});
});

describe("nextDecodeDelayMs", () => {
	it("waits the remainder of the interval", () => {
		expect(nextDecodeDelayMs(100, 30)).toBe(70);
	});

	it("does not wait when the decode already took longer than the interval", () => {
		expect(nextDecodeDelayMs(100, 150)).toBe(0);
	});

	it("does not wait when there is no interval", () => {
		expect(nextDecodeDelayMs(0, 12)).toBe(0);
	});
});
