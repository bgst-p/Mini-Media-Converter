<script lang="ts">
	import './layout.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	let { children }: LayoutProps = $props();

	let isHome = $derived(page.url.pathname === resolve('/'));
	let isAbout = $derived(page.url.pathname === resolve('/about'));
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Media Converter — Local FFmpeg WASM Studio</title>
</svelte:head>

<div class="flex min-h-screen flex-col bg-slate-50/70 text-slate-900">
	<header class="sticky top-0 z-40 border-b border-slate-200/80 bg-white/80 backdrop-blur-md">
		<nav class="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
			<a href={resolve('/')} class="group flex items-center gap-2.5 text-slate-900 transition">
				<div class="flex items-center gap-2">
					<span class="text-base font-bold tracking-tight">Media Converter</span>
					<span
						class="hidden rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-600 ring-1 ring-inset ring-indigo-600/15 sm:inline-block"
					>
						FFMPEG WASM
					</span>
				</div>
			</a>

			<div class="flex items-center gap-1.5">
				<a
					href={resolve('/')}
					aria-current={isHome ? 'page' : undefined}
					class="rounded-lg px-3.5 py-1.5 text-sm font-medium transition {isHome
						? 'bg-slate-900 text-white shadow-sm'
						: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}"
				>
					Converter
				</a>
				<a
					href={resolve('/about')}
					aria-current={isAbout ? 'page' : undefined}
					class="rounded-lg px-3.5 py-1.5 text-sm font-medium transition {isAbout
						? 'bg-slate-900 text-white shadow-sm'
						: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}"
				>
					About
				</a>
			</div>
		</nav>
	</header>

	<main class="flex flex-1 flex-col">
		{@render children()}
	</main>
</div>
