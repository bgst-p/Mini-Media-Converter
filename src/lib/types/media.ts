/**
 * Shared types for conversion presets, FFmpeg engine status, and job outputs.
 */

export type ConversionMode =
	| 'trim'
	| 'compress-mp4'
	| 'convert-webm'
	| 'video-to-gif'
	| 'extract-audio';

export type MediaKind = 'video' | 'audio';
export type EngineThreadMode = 'mt' | 'st';
export type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

export type QualityPreset = 'light' | 'balanced' | 'small';
export type ResolutionPreset = 'original' | '1080p' | '720p' | '480p';
export type WebmCodec = 'vp8' | 'vp9';
export type AudioFormat = 'mp3' | 'wav' | 'm4a';
export type AudioBitrate = '128k' | '192k' | '320k';

export interface ConversionOptions {
	mode: ConversionMode;
	mediaKind: MediaKind;
	inputName: string;
	durationSec: number;
	trimStartSec: number;
	trimEndSec: number;
	// Trim
	trimFastCopy: boolean;
	// Compress MP4 & Convert WebM
	quality: QualityPreset;
	resolution: ResolutionPreset;
	muteAudio: boolean;
	webmCodec: WebmCodec;
	// GIF
	gifFps: number;
	gifWidth: number;
	gifLoopOnce: boolean;
	// Audio
	audioFormat: AudioFormat;
	audioBitrate: AudioBitrate;
}

export interface BuiltCommand {
	args: string[];
	outputExtension: string;
	mimeType: string;
	clipDurationSec: number;
}

export interface ConversionResult {
	url: string;
	filename: string;
	mimeType: string;
	mediaKind: 'video' | 'audio' | 'image';
	originalSize: number;
	outputSize: number;
	mode: ConversionMode;
	threadMode: EngineThreadMode;
	elapsedMs: number;
}
