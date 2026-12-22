/**
 * Pure FFmpeg CLI argument builder for all five conversion modes.
 * Runs without a shell, so filter strings pass directly to libavfilter.
 */
import type {
	AudioFormat,
	BuiltCommand,
	ConversionOptions,
	QualityPreset,
	ResolutionPreset
} from '../types/media';
import { formatSecondsForFfmpeg, getExtension } from './formatTime';

const RESOLUTION_BOUNDS: Record<Exclude<ResolutionPreset, 'original'>, number> = {
	'1080p': 1920,
	'720p': 1280,
	'480p': 854
};

const X264_CRF: Record<QualityPreset, string> = {
	light: '23',
	balanced: '28',
	small: '32'
};

const VP9_CRF: Record<QualityPreset, string> = {
	light: '30',
	balanced: '34',
	small: '39'
};

const VP8_SETTINGS: Record<QualityPreset, { crf: string; maxBitrate: string }> = {
	light: { crf: '10', maxBitrate: '2000k' },
	balanced: { crf: '16', maxBitrate: '1000k' },
	small: { crf: '24', maxBitrate: '500k' }
};

function buildScaleFilter(resolution: ResolutionPreset): string | null {
	if (resolution === 'original') return null;
	const maxDim = RESOLUTION_BOUNDS[resolution];
	// Keeps aspect ratio, handles landscape/portrait/square, never upscales, guarantees even dimensions
	return `scale=min(${maxDim}\\,iw):min(${maxDim}\\,ih):force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
}

function getTrimBounds(options: ConversionOptions): {
	useStart: boolean;
	useDuration: boolean;
	startSec: number;
	clipDurationSec: number;
} {
	const safeStart = Math.max(0, options.trimStartSec);
	const hasKnownDuration = Number.isFinite(options.durationSec) && options.durationSec > 0;
	const effectiveEnd =
		options.trimEndSec > safeStart
			? options.trimEndSec
			: hasKnownDuration
				? options.durationSec
				: 0;

	const useStart = safeStart > 0.05;
	const hasCustomEnd =
		effectiveEnd > safeStart && (!hasKnownDuration || effectiveEnd < options.durationSec - 0.05);
	const useDuration = (useStart && effectiveEnd > safeStart) || hasCustomEnd;

	const clipDurationSec = useDuration
		? Math.max(0.1, effectiveEnd - safeStart)
		: hasKnownDuration
			? options.durationSec
			: 0;

	return { useStart, useDuration, startSec: safeStart, clipDurationSec };
}

function getTrimOutputInfo(
	inputName: string,
	mediaKind: 'video' | 'audio',
	fastCopy: boolean
): { ext: string; mime: string } {
	const inputExt = getExtension(inputName);

	if (mediaKind === 'audio') {
		if (fastCopy) {
			switch (inputExt) {
				case '.mp3':
					return { ext: '.mp3', mime: 'audio/mpeg' };
				case '.wav':
					return { ext: '.wav', mime: 'audio/wav' };
				case '.ogg':
					return { ext: '.ogg', mime: 'audio/ogg' };
				case '.flac':
					return { ext: '.flac', mime: 'audio/flac' };
				case '.m4a':
				case '.aac':
					return { ext: '.m4a', mime: 'audio/mp4' };
				default:
					return { ext: '.m4a', mime: 'audio/mp4' };
			}
		}

		if (inputExt === '.mp3') return { ext: '.mp3', mime: 'audio/mpeg' };
		if (inputExt === '.wav') return { ext: '.wav', mime: 'audio/wav' };
		return { ext: '.m4a', mime: 'audio/mp4' };
	}

	if (fastCopy) {
		switch (inputExt) {
			case '.webm':
				return { ext: '.webm', mime: 'video/webm' };
			case '.mkv':
				return { ext: '.mkv', mime: 'video/x-matroska' };
			case '.mov':
				return { ext: '.mov', mime: 'video/quicktime' };
			default:
				return { ext: '.mp4', mime: 'video/mp4' };
		}
	}

	return { ext: '.mp4', mime: 'video/mp4' };
}

function getAudioFormatInfo(format: AudioFormat): { ext: string; mime: string } {
	switch (format) {
		case 'mp3':
			return { ext: '.mp3', mime: 'audio/mpeg' };
		case 'wav':
			return { ext: '.wav', mime: 'audio/wav' };
		case 'm4a':
			return { ext: '.m4a', mime: 'audio/mp4' };
	}
}

export function previewOutputExtension(options: ConversionOptions): string {
	switch (options.mode) {
		case 'trim':
			return getTrimOutputInfo(options.inputName, options.mediaKind, options.trimFastCopy).ext;
		case 'compress-mp4':
			return '.mp4';
		case 'convert-webm':
			return '.webm';
		case 'video-to-gif':
			return '.gif';
		case 'extract-audio':
			return getAudioFormatInfo(options.audioFormat).ext;
	}
}

export function buildFfmpegCommand(
	inputMemName: string,
	outputMemName: string,
	options: ConversionOptions
): BuiltCommand {
	const { useStart, useDuration, startSec, clipDurationSec } = getTrimBounds(options);
	const args: string[] = ['-y'];

	if (useStart) {
		args.push('-ss', formatSecondsForFfmpeg(startSec));
	}

	args.push('-i', inputMemName);

	if (useDuration) {
		args.push('-t', formatSecondsForFfmpeg(clipDurationSec));
	}

	switch (options.mode) {
		case 'trim': {
			const info = getTrimOutputInfo(options.inputName, options.mediaKind, options.trimFastCopy);

			if (options.trimFastCopy) {
				args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
			} else if (options.mediaKind === 'audio') {
				if (info.ext === '.mp3') {
					args.push('-vn', '-c:a', 'libmp3lame', '-b:a', options.audioBitrate);
				} else if (info.ext === '.wav') {
					args.push('-vn', '-c:a', 'pcm_s16le');
				} else {
					args.push('-vn', '-c:a', 'aac', '-b:a', options.audioBitrate, '-movflags', '+faststart');
				}
			} else {
				args.push(
					'-c:v',
					'libx264',
					'-preset',
					'veryfast',
					'-crf',
					'23',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'aac',
					'-b:a',
					'128k',
					'-movflags',
					'+faststart'
				);
			}

			args.push(outputMemName);
			return { args, outputExtension: info.ext, mimeType: info.mime, clipDurationSec };
		}

		case 'compress-mp4': {
			const scaleFilter = buildScaleFilter(options.resolution);
			if (scaleFilter) {
				args.push('-vf', scaleFilter);
			}

			args.push(
				'-c:v',
				'libx264',
				'-preset',
				'veryfast',
				'-crf',
				X264_CRF[options.quality],
				'-pix_fmt',
				'yuv420p'
			);

			if (options.muteAudio) {
				args.push('-an');
			} else {
				args.push('-c:a', 'aac', '-b:a', '128k');
			}

			args.push('-movflags', '+faststart', outputMemName);
			return { args, outputExtension: '.mp4', mimeType: 'video/mp4', clipDurationSec };
		}

		case 'convert-webm': {
			const scaleFilter = buildScaleFilter(options.resolution);
			if (scaleFilter) {
				args.push('-vf', scaleFilter);
			}

			if (options.webmCodec === 'vp9') {
				args.push(
					'-c:v',
					'libvpx-vp9',
					'-crf',
					VP9_CRF[options.quality],
					'-b:v',
					'0',
					'-deadline',
					'realtime',
					'-cpu-used',
					'4',
					'-row-mt',
					'1',
					'-pix_fmt',
					'yuv420p'
				);
			} else {
				const vp8 = VP8_SETTINGS[options.quality];
				args.push(
					'-c:v',
					'libvpx',
					'-crf',
					vp8.crf,
					'-b:v',
					vp8.maxBitrate,
					'-deadline',
					'realtime',
					'-cpu-used',
					'4',
					'-pix_fmt',
					'yuv420p'
				);
			}

			if (options.muteAudio) {
				args.push('-an');
			} else {
				args.push('-c:a', 'libopus', '-b:a', '96k');
			}

			args.push(outputMemName);
			return { args, outputExtension: '.webm', mimeType: 'video/webm', clipDurationSec };
		}

		case 'video-to-gif': {
			const fps = Math.max(5, Math.min(24, Math.round(options.gifFps)));
			const width = Math.max(240, Math.min(720, Math.round(options.gifWidth)));
			// Single-command palettegen + paletteuse keeps quality crisp without temp files in MEMFS
			const filterGraph = `fps=${fps},scale=min(${width}\\,iw):-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`;

			args.push('-vf', filterGraph, '-loop', options.gifLoopOnce ? '1' : '0', outputMemName);
			return { args, outputExtension: '.gif', mimeType: 'image/gif', clipDurationSec };
		}

		case 'extract-audio': {
			const info = getAudioFormatInfo(options.audioFormat);
			args.push('-vn');

			if (options.audioFormat === 'mp3') {
				args.push('-c:a', 'libmp3lame', '-b:a', options.audioBitrate);
			} else if (options.audioFormat === 'wav') {
				args.push('-c:a', 'pcm_s16le');
			} else {
				args.push('-c:a', 'aac', '-b:a', options.audioBitrate, '-movflags', '+faststart');
			}

			args.push(outputMemName);
			return { args, outputExtension: info.ext, mimeType: info.mime, clipDurationSec };
		}
	}
}
