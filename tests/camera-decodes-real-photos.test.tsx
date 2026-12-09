import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBarcodeCamera } from "../src/use-barcode-camera";

const mockQuagga = vi.hoisted(() => ({
	init: vi.fn(),
	start: vi.fn(),
	stop: vi.fn(),
	onDetected: vi.fn(),
	offDetected: vi.fn(),
	onProcessed: vi.fn(),
	offProcessed: vi.fn(),
}));

vi.mock("@ericblade/quagga2", () => ({ default: mockQuagga }));

const FIXTURES = [
	{ file: "tests/fixtures/ean13-3760371480005.jpeg", code: "3760371480005" },
	{ file: "tests/fixtures/ean13-3760371480197.jpeg", code: "3760371480197" },
];

function Harness() {
	const { containerRef } = useBarcodeCamera({
		enabled: true,
		onScan: () => {},
	});
	return <div ref={containerRef} />;
}

// The config the hook really hands to Quagga.init, minus the live-stream-only parts.
function captureHookDecoderConfig() {
	render(<Harness />);
	const [config] = mockQuagga.init.mock.calls[0];
	return {
		decoder: config.decoder,
		locator: config.locator,
		size: config.inputStream.size,
	};
}

async function decodeWithRealQuagga(
	file: string,
	hookConfig: ReturnType<typeof captureHookDecoderConfig>,
	overrides: Record<string, unknown> = {},
): Promise<string | null> {
	const { default: Quagga } =
		await vi.importActual<typeof import("@ericblade/quagga2")>(
			"@ericblade/quagga2",
		);
	const result = await new Promise<{ codeResult?: { code: string | null } }>(
		(resolve) =>
			Quagga.decodeSingle(
				{
					src: file,
					numOfWorkers: 0,
					decoder: hookConfig.decoder,
					...(hookConfig.locator && { locator: hookConfig.locator }),
					...(hookConfig.size && { inputStream: { size: hookConfig.size } }),
					// Anything the hook leaves unset stays at Quagga's default (800px, medium patches).
					// The scan area is left out: a still photo is not framed inside the viewfinder band.
					...overrides,
				} as never,
				resolve as never,
			),
	);
	return result?.codeResult?.code ?? null;
}

// Control: proves the harness decodes these photos when Quagga is tuned, so a null above is the hook's config, not the harness.
describe("harness control", () => {
	for (const { file, code } of FIXTURES) {
		it(`decodes ${code} with large patches at full resolution`, async () => {
			const hookConfig = captureHookDecoderConfig();

			expect(
				await decodeWithRealQuagga(file, hookConfig, {
					inputStream: { size: 1536 },
					locator: { patchSize: "large", halfSample: true },
				}),
			).toBe(code);
		}, 30000);
	}
});

describe("useBarcodeCamera decoder config on real EAN-13 photos", () => {
	beforeEach(() => {
		mockQuagga.init.mockClear();
	});

	for (const { file, code } of FIXTURES) {
		it(`decodes ${code} with the config the hook sends to Quagga`, async () => {
			const hookConfig = captureHookDecoderConfig();

			expect(await decodeWithRealQuagga(file, hookConfig)).toBe(code);
		}, 30000);
	}
});
