<script lang="ts">
	import { onDestroy } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		cancelActiveJob,
		isCrossOriginIsolated,
		runFfmpegJob,
		terminateEngine,
		JobCancelledError
	} from '../lib/services/ffmpegEngine';
	import { buildFfmpegCommand, previewOutputExtension } from '../lib/utils/ffmpegArgs';
	import {
		detectMediaKind,
		ensureExtension,
		formatBytes,
		formatElapsed,
		formatTimestamp,
		getExtension,
		parseTimestamp,
		stripExtension
	} from '../lib/utils/formatTime';
	import type {
		AudioBitrate,
		AudioFormat,
		ConversionMode,
		ConversionOptions,
		ConversionResult,
		EngineStatus,
		EngineThreadMode,
		MediaKind,
		QualityPreset,
		ResolutionPreset,
		WebmCodec
	} from '../lib/types/media';

	interface ModeTab {
		id: ConversionMode;
		label: string;
		hint: string;
		videoOnly?: boolean;
	}

	const MODE_TABS: readonly ModeTab[] = [
		{ id: 'trim', label: 'Trim / Clip', hint: 'Fast copy or frame-accurate cut' },
		{ id: 'compress-mp4', label: 'Compress MP4', hint: 'H.264 + AAC', videoOnly: true },
		{ id: 'convert-webm', label: 'Convert WebM', hint: 'VP8 / VP9 + Opus', videoOnly: true },
		{ id: 'video-to-gif', label: 'Video to GIF', hint: 'Palette-optimized loop', videoOnly: true },
		{ id: 'extract-audio', label: 'Audio Export', hint: 'MP3, WAV, or M4A' }
	];

	const coiEnabled = isCrossOriginIsolated();
	const MAX_LOG_LINES = 250;

	let fileInputEl: HTMLInputElement | undefined = $state();
	let mediaEl: HTMLMediaElement | undefined = $state();

	let sourceFile = $state<File | null>(null);
	let sourceUrl = $state<string | null>(null);
	let mediaKind = $state<MediaKind>('video');
	let previewUnsupported = $state(false);
	let durationSec = $state(0);
	let videoWidth = $state(0);
	let videoHeight = $state(0);

	let isDragging = $state(false);
	let engineStatus = $state<EngineStatus>('idle');
	let activeThreadMode = $state<EngineThreadMode | null>(null);
	let isProcessing = $state(false);
	let progressPercent = $state(0);
	let progressLabel = $state('');

	// Trim controls
	let trimStartSec = $state(0);
	let trimEndSec = $state(0);
	let trimStartInput = $state('00:00.0');
	let trimEndInput = $state('00:00.0');
	let trimFastCopy = $state(true);

	// Mode & options
	let mode = $state<ConversionMode>('compress-mp4');
	let quality = $state<QualityPreset>('balanced');
	let resolution = $state<ResolutionPreset>('720p');
	let muteAudio = $state(false);
	let webmCodec = $state<WebmCodec>('vp8');
	let gifFps = $state(12);
	let gifWidth = $state(480);
	let gifLoopOnce = $state(false);
	let audioFormat = $state<AudioFormat>('mp3');
	let audioBitrate = $state<AudioBitrate>('192k');
	let customBaseName = $state('');

	// Logs & feedback
	let logs = $state<string[]>([]);
	let showLogs = $state(false);
	let copyLogsDone = $state(false);
	let errorMessage = $state<string | null>(null);
	let statusMessage = $state<string | null>(null);
	let result = $state<ConversionResult | null>(null);

	// Leave guard modal
	let showLeaveModal = $state(false);
	let pendingTarget = $state<URL | null>(null);
	let bypassLeaveGuard = false;
	let copyTimer: ReturnType<typeof setTimeout> | null = null;

	let hasWorkspaceData = $derived(sourceFile !== null || isProcessing || result !== null);

	let currentOptions = $derived<ConversionOptions>({
		mode,
		mediaKind,
		inputName: sourceFile?.name ?? 'media.mp4',
		durationSec,
		trimStartSec,
		trimEndSec,
		trimFastCopy,
		quality,
		resolution,
		muteAudio,
		webmCodec,
		gifFps,
		gifWidth,
		gifLoopOnce,
		audioFormat,
		audioBitrate
	});

	let outputExtension = $derived(previewOutputExtension(currentOptions));

	let resolvedOutputName = $derived.by(() => {
		const rawBase = customBaseName.trim() || defaultBaseName(sourceFile?.name ?? 'output', mode);
		return ensureExtension(rawBase, outputExtension);
	});

	let clipDurationSec = $derived(
		trimEndSec > trimStartSec ? trimEndSec - trimStartSec : Math.max(0, durationSec - trimStartSec)
	);

	let sizeChangeLabel = $derived.by(() => {
		if (!result || result.originalSize <= 0) return '';
		const diffPct = Math.round(((result.outputSize - result.originalSize) / result.originalSize) * 100);
		if (diffPct === 0) return '0%';
		return diffPct < 0 ? `${diffPct}%` : `+${diffPct}%`;
	});

	let sizeChangeIsSmaller = $derived(result !== null && result.outputSize <= result.originalSize);

	onDestroy(() => {
		revokeSource();
		revokeResult();
		terminateEngine();
		if (copyTimer) clearTimeout(copyTimer);
	});

	beforeNavigate(({ to, willUnload, cancel }) => {
		if (bypassLeaveGuard || !hasWorkspaceData) return;

		if (willUnload) {
			cancel();
			return;
		}

		if (to && to.url.pathname !== page.url.pathname) {
			cancel();
			pendingTarget = to.url;
			showLeaveModal = true;
		}
	});

	function defaultBaseName(filename: string, activeMode: ConversionMode): string {
		const base = stripExtension(filename) || 'media';
		switch (activeMode) {
			case 'trim':
				return `${base}-clip`;
			case 'compress-mp4':
				return `${base}-compressed`;
			case 'convert-webm':
				return `${base}-webm`;
			case 'video-to-gif':
				return `${base}`;
			case 'extract-audio':
				return `${base}-audio`;
		}
	}

	function revokeSource() {
		if (sourceUrl) {
			URL.revokeObjectURL(sourceUrl);
			sourceUrl = null;
		}
	}

	function revokeResult() {
		if (result) {
			URL.revokeObjectURL(result.url);
			result = null;
		}
	}

	function appendLog(line: string) {
		const next = logs.length >= MAX_LOG_LINES ? logs.slice(logs.length - MAX_LOG_LINES + 1) : logs;
		logs = [...next, line];
	}

	function handleIncomingFile(fileList: FileList | null) {
		if (!fileList || fileList.length === 0 || isProcessing) return;
		const file = fileList[0];

		revokeSource();
		revokeResult();
		errorMessage = null;
		statusMessage = null;
		previewUnsupported = false;
		durationSec = 0;
		videoWidth = 0;
		videoHeight = 0;
		trimStartSec = 0;
		trimEndSec = 0;
		trimStartInput = '00:00.0';
		trimEndInput = '00:00.0';
		customBaseName = '';

		sourceFile = file;
		sourceUrl = URL.createObjectURL(file);
		mediaKind = detectMediaKind(file);

		if (mediaKind === 'audio' && (mode === 'compress-mp4' || mode === 'convert-webm' || mode === 'video-to-gif')) {
			mode = 'extract-audio';
		} else if (mediaKind === 'video' && mode === 'extract-audio') {
			mode = 'compress-mp4';
		}
	}

	function handleMetadataLoaded() {
		if (!mediaEl) return;
		const rawDuration = mediaEl.duration;
		if (Number.isFinite(rawDuration) && rawDuration > 0) {
			durationSec = rawDuration;
			trimStartSec = 0;
			trimEndSec = rawDuration;
			trimStartInput = formatTimestamp(0);
			trimEndInput = formatTimestamp(rawDuration);
		}
		if (mediaEl instanceof HTMLVideoElement) {
			videoWidth = mediaEl.videoWidth;
			videoHeight = mediaEl.videoHeight;
		}
	}

	function setStartFromPlayer() {
		if (!mediaEl) return;
		const t = Math.max(0, mediaEl.currentTime);
		trimStartSec = durationSec > 0 ? Math.min(t, Math.max(0, trimEndSec - 0.1)) : t;
		trimStartInput = formatTimestamp(trimStartSec);
	}

	function setEndFromPlayer() {
		if (!mediaEl) return;
		const t = Math.max(0.1, mediaEl.currentTime);
		trimEndSec = Math.max(t, trimStartSec + 0.1);
		if (durationSec > 0) trimEndSec = Math.min(trimEndSec, durationSec);
		trimEndInput = formatTimestamp(trimEndSec);
	}

	function applyStartInput() {
		const parsed = parseTimestamp(trimStartInput);
		if (parsed === null) {
			trimStartInput = formatTimestamp(trimStartSec);
			return;
		}
		const maxStart = trimEndSec > 0 ? Math.max(0, trimEndSec - 0.1) : parsed;
		trimStartSec = durationSec > 0 ? Math.min(Math.max(0, parsed), maxStart) : Math.max(0, parsed);
		trimStartInput = formatTimestamp(trimStartSec);
	}

	function applyEndInput() {
		const parsed = parseTimestamp(trimEndInput);
		if (parsed === null) {
			trimEndInput = formatTimestamp(trimEndSec);
			return;
		}
		const clamped = durationSec > 0 ? Math.min(parsed, durationSec) : parsed;
		trimEndSec = clamped > trimStartSec ? clamped : durationSec;
		trimEndInput = formatTimestamp(trimEndSec);
	}

	function resetTrim() {
		trimStartSec = 0;
		trimEndSec = durationSec;
		trimStartInput = formatTimestamp(0);
		trimEndInput = formatTimestamp(durationSec);
	}

	function resetWorkspace() {
		if (isProcessing) {
			cancelActiveJob();
		}
		revokeSource();
		revokeResult();
		sourceFile = null;
		durationSec = 0;
		videoWidth = 0;
		videoHeight = 0;
		previewUnsupported = false;
		trimStartSec = 0;
		trimEndSec = 0;
		trimStartInput = '00:00.0';
		trimEndInput = '00:00.0';
		customBaseName = '';
		errorMessage = null;
		statusMessage = null;
		progressPercent = 0;
		progressLabel = '';
		isProcessing = false;
		if (engineStatus === 'loading') engineStatus = 'idle';
	}

	function triggerDownload(url: string, filename: string) {
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
	}

	async function startConversion() {
		if (!sourceFile || isProcessing) return;

		if (trimEndSec > 0 && trimEndSec <= trimStartSec + 0.05) {
			errorMessage = 'End time must be greater than Start time.';
			return;
		}

		errorMessage = null;
		statusMessage = null;
		revokeResult();
		isProcessing = true;
		progressPercent = 0;
		progressLabel = 'Preparing job...';

		const targetFilename = resolvedOutputName;
		const optionsSnapshot: ConversionOptions = { ...currentOptions };
		let previewKind: 'video' | 'audio' | 'image' = 'video';
		if (optionsSnapshot.mode === 'video-to-gif') {
			previewKind = 'image';
		} else if (
			optionsSnapshot.mode === 'extract-audio' ||
			(optionsSnapshot.mode === 'trim' && optionsSnapshot.mediaKind === 'audio')
		) {
			previewKind = 'audio';
		}

		const sampleCmd = buildFfmpegCommand('in', 'out', optionsSnapshot);
		const expectedDuration =
			sampleCmd.clipDurationSec > 0 ? sampleCmd.clipDurationSec : durationSec;

		try {
			const jobOutput = await runFfmpegJob({
				inputFile: sourceFile,
				inputExt: getExtension(sourceFile.name),
				outputExt: sampleCmd.outputExtension,
				mimeType: sampleCmd.mimeType,
				expectedDurationSec: expectedDuration,
				argsFor: (inputMemName, outputMemName) =>
					buildFfmpegCommand(inputMemName, outputMemName, optionsSnapshot).args,
				onStatus: (status, threadMode) => {
					engineStatus = status;
					activeThreadMode = threadMode;
				},
				onLog: appendLog,
				onProgress: (pct, label) => {
					progressPercent = pct;
					progressLabel = label;
				}
			});

			const url = URL.createObjectURL(jobOutput.blob);
			result = {
				url,
				filename: targetFilename,
				mimeType: sampleCmd.mimeType,
				mediaKind: previewKind,
				originalSize: sourceFile.size,
				outputSize: jobOutput.blob.size,
				mode: optionsSnapshot.mode,
				threadMode: jobOutput.threadMode,
				elapsedMs: jobOutput.elapsedMs
			};

			statusMessage = `Done in ${formatElapsed(jobOutput.elapsedMs)} (${jobOutput.threadMode === 'mt' ? 'multi-threaded' : 'single-threaded'}). Saved as ${targetFilename}.`;
			triggerDownload(url, targetFilename);
		} catch (err) {
			if (err instanceof JobCancelledError) {
				statusMessage = 'Conversion cancelled. Engine reset and ready for the next file.';
				engineStatus = 'idle';
				activeThreadMode = null;
			} else {
				errorMessage = err instanceof Error ? err.message : 'FFmpeg conversion failed.';
				showLogs = true;
			}
		} finally {
			isProcessing = false;
		}
	}

	function handleCancel() {
		cancelActiveJob();
		progressLabel = 'Terminating FFmpeg worker...';
	}

	async function copyLogs() {
		if (logs.length === 0) return;
		try {
			await navigator.clipboard.writeText(logs.join('\n'));
			copyLogsDone = true;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copyLogsDone = false;
			}, 2000);
		} catch {
			errorMessage = 'Clipboard copy failed. Select and copy logs manually.';
		}
	}

	function cancelLeave() {
		showLeaveModal = false;
		pendingTarget = null;
	}

	async function confirmLeave() {
		const target = pendingTarget;
		showLeaveModal = false;
		pendingTarget = null;
		if (!target) return;

		bypassLeaveGuard = true;
		try {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			await goto(target);
		} finally {
			bypassLeaveGuard = false;
		}
	}

	function handleModalKeydown(e: KeyboardEvent) {
		if (showLeaveModal && e.key === 'Escape') {
			cancelLeave();
		}
	}
</script>

<svelte:window onkeydown={handleModalKeydown} />

<input
	bind:this={fileInputEl}
	type="file"
	accept="video/*,audio/*,.mkv,.avi,.mov,.flv,.m4a,.flac"
	class="hidden"
	onchange={(e) => {
		handleIncomingFile(e.currentTarget.files);
		e.currentTarget.value = '';
	}}
/>

<div class="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
	<header class="mb-6 text-center">
		<h1 class="text-3xl font-bold tracking-tight text-slate-900">Mini Media Converter</h1>
		<p class="mx-auto mt-2 max-w-xl text-sm text-balance text-slate-600">
			Trim clips, compress MP4, convert to WebM or GIF, and extract audio directly in your browser
			with self-hosted FFmpeg WASM. Zero uploads.
		</p>

		<!-- Engine Status Pills -->
		<div class="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] font-medium">
			<span
				class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 ring-1 ring-inset {coiEnabled
					? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
					: 'bg-amber-50 text-amber-700 ring-amber-600/20'}"
			>
				<span class="h-1.5 w-1.5 rounded-full {coiEnabled ? 'bg-emerald-500' : 'bg-amber-500'}"></span>
				{coiEnabled ? 'Cross-Origin Isolated (SharedArrayBuffer)' : 'Single-Thread Mode Only'}
			</span>

			<span
				class="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-600 ring-1 ring-inset ring-slate-200"
			>
				{#if engineStatus === 'loading'}
					Loading {activeThreadMode === 'mt' ? 'multi-thread' : 'single-thread'} core...
				{:else if engineStatus === 'ready'}
					Engine ready: {activeThreadMode === 'mt' ? 'Multi-threaded' : 'Single-threaded'}
				{:else if engineStatus === 'error'}
					Engine error
				{:else}
					Engine: Lazy-load on first convert
				{/if}
			</span>
		</div>
	</header>

	<!-- Banners -->
	{#if errorMessage}
		<div
			role="alert"
			class="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
		>
			<span class="wrap-break-word">{errorMessage}</span>
			<button
				type="button"
				onclick={() => (errorMessage = null)}
				class="shrink-0 cursor-pointer text-xs font-semibold text-red-600 hover:text-red-800"
			>
				Dismiss
			</button>
		</div>
	{/if}

	{#if statusMessage}
		<div
			class="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
		>
			<span>{statusMessage}</span>
			<button
				type="button"
				onclick={() => (statusMessage = null)}
				class="shrink-0 cursor-pointer text-xs font-semibold text-emerald-700 hover:text-emerald-900"
			>
				Dismiss
			</button>
		</div>
	{/if}

	{#if !sourceFile}
		<!-- Empty Dropzone -->
		<button
			type="button"
			onclick={() => fileInputEl?.click()}
			ondragover={(e) => {
				e.preventDefault();
				isDragging = true;
			}}
			ondragleave={() => (isDragging = false)}
			ondrop={(e) => {
				e.preventDefault();
				isDragging = false;
				handleIncomingFile(e.dataTransfer?.files ?? null);
			}}
			class="flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-16 text-center transition {isDragging
				? 'border-indigo-500 bg-indigo-50'
				: 'border-slate-300 bg-white hover:border-indigo-400 hover:bg-slate-50/80'}"
		>
			<div
				class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 ring-1 ring-inset ring-indigo-600/15"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-7 w-7"
					aria-hidden="true"
				>
					<rect width="18" height="18" x="3" y="3" rx="2" />
					<path d="m10 8 6 4-6 4Z" />
				</svg>
			</div>
			<p class="text-base font-semibold text-slate-800">Drop a video or audio file here</p>
			<p class="mt-1.5 text-xs text-slate-500">
				MP4, MOV, WebM, MKV, MP3, WAV, M4A, OGG, FLAC · Best suited for short clips under ~150 MB
			</p>
		</button>

		<div class="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
			<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
				<p class="text-xs font-semibold text-slate-900">Multi-Threaded WASM</p>
				<p class="mt-1 text-[11px] leading-relaxed text-slate-500">
					Uses SharedArrayBuffer via COOP/COEP headers for faster encoding, with automatic
					single-thread fallback.
				</p>
			</div>
			<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
				<p class="text-xs font-semibold text-slate-900">Self-Hosted Same-Origin</p>
				<p class="mt-1 text-[11px] leading-relaxed text-slate-500">
					FFmpeg core binaries are copied on build and served from your own domain—no third-party CDN
					dependencies.
				</p>
			</div>
			<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
				<p class="text-xs font-semibold text-slate-900">5 Local Workflows</p>
				<p class="mt-1 text-[11px] leading-relaxed text-slate-500">
					Trim (stream copy or re-encode), Compress MP4, Convert WebM (VP8/VP9), Video to GIF, and
					Audio Export.
				</p>
			</div>
		</div>
	{:else}
		<div class="space-y-4">
			<!-- Source File Summary -->
			<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
				<div class="min-w-0">
					<div class="flex items-center gap-2">
						<span class="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold uppercase text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
							{mediaKind}
						</span>
						<p class="truncate text-sm font-semibold text-slate-900">{sourceFile.name}</p>
					</div>
					<p class="mt-1 text-xs text-slate-500 tabular-nums">
						{formatBytes(sourceFile.size)}
						{#if durationSec > 0}
							· {formatTimestamp(durationSec)}
						{/if}
						{#if videoWidth > 0 && videoHeight > 0}
							· {videoWidth}×{videoHeight}
						{/if}
					</p>
				</div>
				<div class="flex items-center gap-2">
					<button
						type="button"
						disabled={isProcessing}
						onclick={() => fileInputEl?.click()}
						class="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
					>
						Replace File
					</button>
					<button
						type="button"
						disabled={isProcessing}
						onclick={resetWorkspace}
						class="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
					>
						Clear
					</button>
				</div>
			</div>

			<!-- Preview & Trim Range -->
			<div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
				{#if sourceUrl && !previewUnsupported}
					{#if mediaKind === 'video'}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							bind:this={mediaEl}
							src={sourceUrl}
							controls
							preload="metadata"
							onloadedmetadata={handleMetadataLoaded}
							onerror={() => (previewUnsupported = true)}
							class="mx-auto max-h-72 w-full rounded-lg bg-slate-950 object-contain"
						></video>
					{:else}
						<audio
							bind:this={mediaEl}
							src={sourceUrl}
							controls
							preload="metadata"
							onloadedmetadata={handleMetadataLoaded}
							onerror={() => (previewUnsupported = true)}
							class="w-full"
						></audio>
					{/if}
				{:else}
					<div class="rounded-lg bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
						Browser preview is unavailable for this container/codec, but FFmpeg can still process and
						convert the file.
					</div>
				{/if}

				<!-- Trim Controls -->
				<div class="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-slate-100 pt-4">
					<div class="flex flex-wrap items-end gap-3">
						<div>
							<label for="trim-start" class="mb-1 block text-[11px] font-medium text-slate-600">
								Start (MM:SS.s)
							</label>
							<div class="flex items-center gap-1.5">
								<input
									id="trim-start"
									type="text"
									bind:value={trimStartInput}
									onblur={applyStartInput}
									onkeydown={(e) => {
										if (e.key === 'Enter') applyStartInput();
									}}
									disabled={isProcessing}
									class="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-50"
								/>
								{#if !previewUnsupported}
									<button
										type="button"
										disabled={isProcessing}
										onclick={setStartFromPlayer}
										class="cursor-pointer rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
									>
										Use Current
									</button>
								{/if}
							</div>
						</div>

						<div>
							<label for="trim-end" class="mb-1 block text-[11px] font-medium text-slate-600">
								End (MM:SS.s)
							</label>
							<div class="flex items-center gap-1.5">
								<input
									id="trim-end"
									type="text"
									bind:value={trimEndInput}
									onblur={applyEndInput}
									onkeydown={(e) => {
										if (e.key === 'Enter') applyEndInput();
									}}
									disabled={isProcessing}
									class="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-50"
								/>
								{#if !previewUnsupported}
									<button
										type="button"
										disabled={isProcessing}
										onclick={setEndFromPlayer}
										class="cursor-pointer rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
									>
										Use Current
									</button>
								{/if}
							</div>
						</div>
					</div>

					<div class="flex items-center gap-3 text-xs text-slate-500">
						{#if clipDurationSec > 0}
							<span class="tabular-nums">Clip: <strong class="text-slate-800">{formatTimestamp(clipDurationSec)}</strong></span>
						{/if}
						<button
							type="button"
							disabled={isProcessing}
							onclick={resetTrim}
							class="cursor-pointer font-medium text-indigo-600 hover:text-indigo-700 disabled:opacity-50"
						>
							Reset Trim
						</button>
					</div>
				</div>
			</div>

			<!-- Mode Selector & Presets -->
			<div class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
				<div class="flex flex-wrap gap-2">
					{#each MODE_TABS as tab (tab.id)}
						<button
							type="button"
							disabled={Boolean(tab.videoOnly && mediaKind === 'audio') || isProcessing}
							onclick={() => (mode = tab.id)}
							class="cursor-pointer rounded-lg border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-40 {mode === tab.id
								? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
								: 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}"
						>
							<span class="block text-xs font-semibold">{tab.label}</span>
							<span class="block text-[10px] {mode === tab.id ? 'text-indigo-100' : 'text-slate-400'}">
								{tab.hint}
							</span>
						</button>
					{/each}
				</div>

				<!-- Dynamic Options Panel -->
				<div class="mt-5 border-t border-slate-100 pt-4">
					{#if mode === 'trim'}
						<div class="flex flex-wrap items-center gap-4">
							<label class="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
								<input
									type="radio"
									name="trim-strategy"
									checked={trimFastCopy}
									onchange={() => (trimFastCopy = true)}
									disabled={isProcessing}
									class="text-indigo-600 focus:ring-indigo-500"
								/>
								<span><strong>Fast Stream Copy</strong> (instant, no quality loss, keyframe-aligned)</span>
							</label>
							<label class="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
								<input
									type="radio"
									name="trim-strategy"
									checked={!trimFastCopy}
									onchange={() => (trimFastCopy = false)}
									disabled={isProcessing}
									class="text-indigo-600 focus:ring-indigo-500"
								/>
								<span><strong>Re-encode</strong> (frame-accurate cut, slower)</span>
							</label>
						</div>
					{:else if mode === 'compress-mp4' || mode === 'convert-webm'}
						<div class="grid grid-cols-1 gap-4 sm:grid-cols-4">
							{#if mode === 'convert-webm'}
								<div>
									<label for="webm-codec" class="mb-1 block text-xs font-medium text-slate-600">
										WebM Codec
									</label>
									<select
										id="webm-codec"
										bind:value={webmCodec}
										disabled={isProcessing}
										class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
									>
										<option value="vp8">VP8 (Faster WASM)</option>
										<option value="vp9">VP9 (Smaller File)</option>
									</select>
								</div>
							{/if}

							<div>
								<label for="video-quality" class="mb-1 block text-xs font-medium text-slate-600">
									Quality Preset
								</label>
								<select
									id="video-quality"
									bind:value={quality}
									disabled={isProcessing}
									class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								>
									<option value="light">Light (Higher quality)</option>
									<option value="balanced">Balanced (Recommended)</option>
									<option value="small">Small (Max compression)</option>
								</select>
							</div>

							<div>
								<label for="video-res" class="mb-1 block text-xs font-medium text-slate-600">
									Max Resolution
								</label>
								<select
									id="video-res"
									bind:value={resolution}
									disabled={isProcessing}
									class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								>
									<option value="original">Original</option>
									<option value="1080p">1080p</option>
									<option value="720p">720p</option>
									<option value="480p">480p</option>
								</select>
							</div>

							<label class="flex cursor-pointer items-center gap-2 self-end rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-700">
								<input
									type="checkbox"
									bind:checked={muteAudio}
									disabled={isProcessing}
									class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
								/>
								<span>Mute / strip audio</span>
							</label>
						</div>

						{#if mode === 'convert-webm' && webmCodec === 'vp9'}
							<p class="mt-3 text-[11px] text-amber-700">
								Note: VP9 achieves smaller file sizes than VP8, but encodes noticeably slower in
								browser WASM. Trim long videos first for best responsiveness.
							</p>
						{/if}
					{:else if mode === 'video-to-gif'}
						<div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
							<div>
								<label for="gif-fps" class="mb-1 block text-xs font-medium text-slate-600">
									Frame Rate (FPS)
								</label>
								<select
									id="gif-fps"
									bind:value={gifFps}
									disabled={isProcessing}
									class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								>
									<option value={10}>10 FPS</option>
									<option value={12}>12 FPS (Balanced)</option>
									<option value={15}>15 FPS</option>
									<option value={20}>20 FPS</option>
									<option value={24}>24 FPS</option>
								</select>
							</div>

							<div>
								<label for="gif-width" class="mb-1 block text-xs font-medium text-slate-600">
									Max Width
								</label>
								<select
									id="gif-width"
									bind:value={gifWidth}
									disabled={isProcessing}
									class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								>
									<option value={320}>320 px (Tiny)</option>
									<option value={480}>480 px (Standard)</option>
									<option value={640}>640 px (Sharp)</option>
								</select>
							</div>

							<label class="flex cursor-pointer items-center gap-2 self-end rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-700">
								<input
									type="checkbox"
									bind:checked={gifLoopOnce}
									disabled={isProcessing}
									class="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
								/>
								<span>Play once (no loop)</span>
							</label>
						</div>
					{:else if mode === 'extract-audio'}
						<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
							<div>
								<label for="audio-fmt" class="mb-1 block text-xs font-medium text-slate-600">
									Output Format
								</label>
								<select
									id="audio-fmt"
									bind:value={audioFormat}
									disabled={isProcessing}
									class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
								>
									<option value="mp3">MP3 (Universal)</option>
									<option value="m4a">M4A / AAC (Compact)</option>
									<option value="wav">WAV (Uncompressed PCM)</option>
								</select>
							</div>

							{#if audioFormat !== 'wav'}
								<div>
									<label for="audio-br" class="mb-1 block text-xs font-medium text-slate-600">
										Audio Bitrate
									</label>
									<select
										id="audio-br"
										bind:value={audioBitrate}
										disabled={isProcessing}
										class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
									>
										<option value="128k">128 kbps</option>
										<option value="192k">192 kbps</option>
										<option value="320k">320 kbps</option>
									</select>
								</div>
							{/if}
						</div>
					{/if}
				</div>

				<!-- Output Name & Action -->
				<div class="mt-5 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-end">
					<div class="flex-1">
						<label for="output-name" class="mb-1 block text-xs font-medium text-slate-600">
							Output Filename (<code class="text-[11px]">{outputExtension}</code> appended automatically)
						</label>
						<input
							id="output-name"
							type="text"
							bind:value={customBaseName}
							disabled={isProcessing}
							placeholder={defaultBaseName(sourceFile.name, mode)}
							class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-50"
						/>
					</div>

					{#if isProcessing}
						<button
							type="button"
							onclick={handleCancel}
							class="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-5 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-100"
						>
							Cancel
						</button>
					{:else}
						<button
							type="button"
							onclick={() => void startConversion()}
							class="cursor-pointer rounded-lg bg-indigo-600 px-6 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700"
						>
							Convert &amp; Download
						</button>
					{/if}
				</div>

				{#if isProcessing}
					<div class="mt-4 space-y-1.5">
						<div class="flex items-center justify-between text-xs font-medium text-slate-600">
							<span>{progressLabel}</span>
							<span class="tabular-nums">{progressPercent}%</span>
						</div>
						<div class="h-2 w-full overflow-hidden rounded-full bg-slate-100">
							<div
								style="width: {progressPercent}%;"
								class="h-full rounded-full bg-indigo-600 transition-all duration-150"
							></div>
						</div>
					</div>
				{/if}
			</div>

			<!-- Output Result Card -->
			{#if result}
				<div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-5">
					<div class="flex flex-wrap items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="truncate text-sm font-semibold text-emerald-900">{result.filename}</p>
							<p class="mt-0.5 text-xs text-emerald-800 tabular-nums">
								{formatBytes(result.originalSize)} → {formatBytes(result.outputSize)}
								<span
									class="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold {sizeChangeIsSmaller
										? 'bg-emerald-200/70 text-emerald-900'
										: 'bg-amber-100 text-amber-800'}"
								>
									{sizeChangeLabel}
								</span>
								· {formatElapsed(result.elapsedMs)} · {result.threadMode === 'mt' ? 'MT' : 'ST'}
							</p>
						</div>
						<button
							type="button"
							onclick={() => result && triggerDownload(result.url, result.filename)}
							class="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-800"
						>
							Download Again
						</button>
					</div>

					<div class="mt-4">
						{#if result.mediaKind === 'image'}
							<img
								src={result.url}
								alt={result.filename}
								class="mx-auto max-h-72 rounded-lg border border-emerald-200 bg-white object-contain"
							/>
						{:else if result.mediaKind === 'audio'}
							<audio src={result.url} controls class="w-full"></audio>
						{:else}
							<!-- svelte-ignore a11y_media_has_caption -->
							<video
								src={result.url}
								controls
								class="mx-auto max-h-72 w-full rounded-lg bg-slate-950 object-contain"
							></video>
						{/if}
					</div>
				</div>
			{/if}

			<!-- Collapsible FFmpeg Logs -->
			<div class="rounded-xl border border-slate-200 bg-white shadow-sm">
				<div class="flex items-center justify-between px-4 py-2.5">
					<button
						type="button"
						onclick={() => (showLogs = !showLogs)}
						class="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 hover:text-slate-900"
					>
						<span>{showLogs ? '▾' : '▸'}</span>
						<span>FFmpeg Console Logs ({logs.length})</span>
					</button>

					{#if showLogs && logs.length > 0}
						<div class="flex items-center gap-2">
							<button
								type="button"
								onclick={() => void copyLogs()}
								class="cursor-pointer text-[11px] font-medium text-indigo-600 hover:text-indigo-700"
							>
								{copyLogsDone ? 'Copied' : 'Copy'}
							</button>
							<button
								type="button"
								onclick={() => (logs = [])}
								class="cursor-pointer text-[11px] font-medium text-slate-500 hover:text-slate-700"
							>
								Clear
							</button>
						</div>
					{/if}
				</div>

				{#if showLogs}
					<div class="max-h-56 overflow-y-auto rounded-b-xl bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200">
						{#if logs.length === 0}
							<p class="text-slate-500">No logs yet. Start a conversion to view FFmpeg output.</p>
						{:else}
							{#each logs as line, idx (`${idx}-${line.slice(0, 24)}`)}
								<div class="whitespace-pre-wrap break-all">{line}</div>
							{/each}
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<!-- Leave Confirmation Modal -->
{#if showLeaveModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel navigation"
			onclick={cancelLeave}
			class="fixed inset-0 cursor-default bg-slate-900/50 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="leave-modal-title"
			class="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
		>
			<div class="flex items-start gap-3">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-5 w-5"
						aria-hidden="true"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				</div>

				<div class="flex-1">
					<h2 id="leave-modal-title" class="text-base font-bold text-slate-900">
						Leave converter and cancel active work?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-600">
						Leaving this page will terminate any active FFmpeg job and clear your loaded media and
						converted output from memory.
					</p>
				</div>
			</div>

			<div class="mt-5 flex flex-wrap justify-end gap-2">
				<button
					type="button"
					onclick={cancelLeave}
					class="cursor-pointer rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
				>
					Stay Here
				</button>
				<button
					type="button"
					onclick={confirmLeave}
					class="cursor-pointer rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700"
				>
					Leave &amp; Clear
				</button>
			</div>
		</div>
	</div>
{/if}
