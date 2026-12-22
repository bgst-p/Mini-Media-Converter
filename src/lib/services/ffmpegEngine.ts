/**
 * Lazy-loaded singleton wrapper for FFmpeg.wasm.
 * Prefers multi-threaded core (@ffmpeg/core-mt) when crossOriginIsolated is enabled
 * and falls back automatically to single-threaded core (@ffmpeg/core).
 * All assets load same-origin from /ffmpeg/ via toBlobURL() to stay Vite- and COEP-safe.
 */
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import type { EngineStatus, EngineThreadMode } from '../types/media';

export class JobCancelledError extends Error {
	constructor() {
		super('Conversion cancelled.');
		this.name = 'JobCancelledError';
	}
}

interface CoreAssetUrls {
	coreURL: string;
	wasmURL: string;
}

interface ExecuteJobParams {
	inputFile: File;
	inputExt: string;
	outputExt: string;
	mimeType: string;
	argsFor: (inputMemName: string, outputMemName: string) => string[];
	expectedDurationSec: number;
	onStatus?: (status: EngineStatus, threadMode: EngineThreadMode | null, message?: string) => void;
	onLog?: (line: string) => void;
	onProgress?: (percent: number, label: string) => void;
}

interface ExecuteJobOutput {
	blob: Blob;
	threadMode: EngineThreadMode;
	elapsedMs: number;
}

let instance: FFmpeg | null = null;
let loadedMode: EngineThreadMode | null = null;
let activeCancelRequested = false;

const cachedAssets: Partial<Record<EngineThreadMode, CoreAssetUrls>> = {};
let activeLogSink: ((line: string) => void) | null = null;
let activeProgressSink: ((percent: number, label: string) => void) | null = null;
let activeExpectedDurationSec = 0;

export function isCrossOriginIsolated(): boolean {
	return typeof window !== 'undefined' && window.crossOriginIsolated === true;
}

export function getEngineState(): { status: EngineStatus; threadMode: EngineThreadMode | null } {
	if (instance && loadedMode) {
		return { status: 'ready', threadMode: loadedMode };
	}
	return { status: 'idle', threadMode: null };
}

async function fetchCoreAssets(
	mode: EngineThreadMode,
	onLog?: (line: string) => void
): Promise<CoreAssetUrls> {
	const existing = cachedAssets[mode];
	if (existing) return existing;

	const base = mode === 'mt' ? '/ffmpeg/mt' : '/ffmpeg/st';
	onLog?.(
		`[engine] Loading self-hosted ${mode === 'mt' ? 'multi-thread' : 'single-thread'} core from ${base}...`
	);

	const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript');
	const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm');

	const urls: CoreAssetUrls = { coreURL, wasmURL };
	cachedAssets[mode] = urls;
	return urls;
}


async function loadMode(
	mode: EngineThreadMode,
	onLog?: (line: string) => void
): Promise<FFmpeg> {
	const ffmpeg = new FFmpeg();

	ffmpeg.on('log', ({ message }) => {
		if (message) {
			activeLogSink?.(message);
		}
	});

	ffmpeg.on('progress', ({ progress, time }) => {
		if (!activeProgressSink) return;

		let pct = 0;
		if (activeExpectedDurationSec > 0 && Number.isFinite(time) && time > 0) {
			pct = (time / (activeExpectedDurationSec * 1_000_000)) * 100;
		} else if (Number.isFinite(progress)) {
			pct = progress * 100;
		}

		const clamped = Math.max(0, Math.min(99, Math.round(pct)));
		activeProgressSink(clamped, `Processing media (${clamped}%)...`);
	});

	const assets = await fetchCoreAssets(mode, onLog);
	await ffmpeg.load(assets);
	return ffmpeg;
}

async function ensureEngine(
	onStatus?: ExecuteJobParams['onStatus'],
	onLog?: (line: string) => void
): Promise<{ ffmpeg: FFmpeg; threadMode: EngineThreadMode }> {
	if (instance && loadedMode) {
		return { ffmpeg: instance, threadMode: loadedMode };
	}

	const canUseMt = isCrossOriginIsolated();
	const attemptOrder: EngineThreadMode[] = canUseMt ? ['mt', 'st'] : ['st'];
	let lastError: unknown = null;

	for (const mode of attemptOrder) {
		onStatus?.(
			'loading',
			mode,
			mode === 'mt'
				? 'Initializing multi-threaded FFmpeg WASM core...'
				: 'Initializing single-threaded FFmpeg WASM core...'
		);

		try {
			const ffmpeg = await loadMode(mode, onLog);
			instance = ffmpeg;
			loadedMode = mode;
			onLog?.(
				`[engine] Ready (${mode === 'mt' ? 'multi-threaded via SharedArrayBuffer' : 'single-threaded fallback'}).`
			);
			onStatus?.('ready', mode);
			return { ffmpeg, threadMode: mode };
		} catch (err) {
			lastError = err;
			const reason = err instanceof Error ? err.message : String(err);
			onLog?.(`[engine] Failed to initialize ${mode} core: ${reason}`);

			if (mode === 'mt') {
				onLog?.('[engine] Falling back to single-threaded core...');
			}
		}
	}

	onStatus?.('error', null);
	throw new Error(
		lastError instanceof Error
			? `Could not load FFmpeg WASM engine: ${lastError.message}`
			: 'Could not load FFmpeg WASM engine.'
	);
}

export async function runFfmpegJob(params: ExecuteJobParams): Promise<ExecuteJobOutput> {
	activeCancelRequested = false;
	const recentLogs: string[] = [];

	activeLogSink = (line: string) => {
		recentLogs.push(line);
		if (recentLogs.length > 25) recentLogs.shift();
		params.onLog?.(line);
	};
	activeProgressSink = params.onProgress ?? null;
	activeExpectedDurationSec = params.expectedDurationSec;

	const jobId = crypto.randomUUID().slice(0, 8);
	const inputMemName = `input_${jobId}${params.inputExt || ''}`;
	const outputMemName = `output_${jobId}${params.outputExt}`;

	let ffmpeg: FFmpeg | null = null;
	const startedAt = performance.now();

	try {
		params.onProgress?.(2, 'Loading FFmpeg engine...');
		const engine = await ensureEngine(params.onStatus, activeLogSink);
        ffmpeg = engine.ffmpeg;
        const threadMode = engine.threadMode;


		if (activeCancelRequested) {
			throw new JobCancelledError();
		}

		params.onProgress?.(5, 'Writing input file to WASM memory...');
		const inputBytes = new Uint8Array(await params.inputFile.arrayBuffer());
		await ffmpeg.writeFile(inputMemName, inputBytes);

		if (activeCancelRequested) {
			throw new JobCancelledError();
		}

		const args = params.argsFor(inputMemName, outputMemName);
		params.onLog?.(`[cmd] ffmpeg ${args.join(' ')}`);
		params.onProgress?.(8, 'Starting FFmpeg encoding...');

		const exitCode = await ffmpeg.exec(args);

		if (activeCancelRequested) {
			throw new JobCancelledError();
		}

		if (exitCode !== 0) {
			const tail = recentLogs.slice(-4).join(' | ');
			throw new Error(
				tail ? `FFmpeg exited with code ${exitCode}: ${tail}` : `FFmpeg exited with code ${exitCode}.`
			);
		}

		params.onProgress?.(99, 'Reading output file from WASM memory...');
		const rawOutput = await ffmpeg.readFile(outputMemName);
		if (typeof rawOutput === 'string') {
			throw new Error('FFmpeg returned unexpected text output instead of binary media.');
		}

		// Copy into a standard ArrayBuffer-backed Uint8Array so Blob creation works safely in mt mode
		const safeBytes = new Uint8Array(rawOutput.byteLength);
		safeBytes.set(rawOutput);
		const blob = new Blob([safeBytes], { type: params.mimeType });

		params.onProgress?.(100, 'Complete');
		return {
			blob,
			threadMode,
			elapsedMs: performance.now() - startedAt
		};
	} catch (err) {
		if (activeCancelRequested) {
			throw new JobCancelledError();
		}
		throw err instanceof Error ? err : new Error(String(err));
	} finally {
		if (ffmpeg && !activeCancelRequested) {
			try {
				await ffmpeg.deleteFile(inputMemName);
			} catch {
				// Ignore cleanup failure if input was never written
			}
			try {
				await ffmpeg.deleteFile(outputMemName);
			} catch {
				// Ignore cleanup failure if output was never created
			}
		}
		activeLogSink = null;
		activeProgressSink = null;
		activeExpectedDurationSec = 0;
	}
}

export function cancelActiveJob(): void {
	activeCancelRequested = true;
	if (instance) {
		try {
			instance.terminate();
		} catch {
			// Ignore termination errors
		}
		instance = null;
		loadedMode = null;
	}
}

export function terminateEngine(): void {
	cancelActiveJob();
	activeCancelRequested = false;
}
