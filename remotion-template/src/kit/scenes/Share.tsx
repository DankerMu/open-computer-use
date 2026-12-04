// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: degueba/onda 3c814051269597b31fee1603bef7ccfb93d091b6 registry/components/bar-chart/BarChart.tsx MIT
//
// The report's share (task 4.3): a title, the whole's figure, and one row
// per part, each its label, a track filled to the part's share of the
// whole, and its figure. Only the choreography comes from the source above,
// no code: the bars grow from their left ends one after another on the
// smooth spring, without overshoot, after the title and the whole have
// landed, all within the kit's entrance.
//
// Every figure is its `display`, the data module's text, drawn verbatim.
// No part percent is computed or drawn. A part's fill covers
// clamp(part.value / whole.value, 0, 1) of its track, and nothing when the
// whole's value is at most 0 or the ratio is not finite; a part above the
// whole fills its track and stays in bounds (refusing it is kit check's,
// task 5.1). A share has no image layout; the report schema refuses an
// image on it, so the prop is accepted and unused.
//
// The arithmetic, with fit(px, size) = ⌊px / size⌋ − 2 at the theme's sizes
// (heading 64, caption 36) and line height 1.4, in TEXT_BOX (1728 × 784):
//   - the title at heading on its own row, fit(1728) = 25, above its limit
//     of 12, and the whole's figure at heading on the next, also fit 25; two
//     12-code-point boxes at heading do not fit side by side (2 × 14 × 64 =
//     1792 > 1728);
//   - a part's row: its label at caption in a 504 px column at x 96 (fit
//     12, the item label limit), a 24 px high track from x 624 to 1296,
//     centred on the row, and its figure at caption in a 504 px column at x
//     1320 (fit 12, the figure limit), with 24 px gaps: 504 + 24 + 672 + 24
//     + 504 = 1728;
//   - height: 2 × 89.6 + 5 × 50.4 and six 24 px gaps make 575.2 of 784.

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Enter, Grow, Lines, SceneText, column, fit} from './layout.tsx';
import type {SceneProps, Theme} from './layout.tsx';

const KIND = 'share';
const SIDE = 504;
const TRACK = 672;

type Part = {label: string; display: string; value: number};
type Content = {title: string; whole: {display: string; value: number}; parts: Part[]};

// The share of a part's track its fill covers.
const filled = (part: number, whole: number) => {
	const ratio = part / whole;
	return whole > 0 && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
};

const Row = ({part, whole, beat, theme}: {part: Part; whole: number; beat: number; theme: Theme}) => {
	const {brand, spacing} = theme;
	const track = spacing[2];
	const radius = spacing[0] / 2;
	const maxWidth = fit(SIDE, 'caption', theme);
	return (
		<Enter kind={KIND} beat={beat} theme={theme} style={{display: 'flex', flexDirection: 'row', alignItems: 'center', gap: spacing[2]}}>
			<Lines text={part.label} maxWidth={maxWidth} size="caption" color={brand.text} theme={theme} />
			<div style={{width: TRACK, height: track, flexShrink: 0, borderRadius: radius, backgroundColor: brand.surface2}}>
				<Grow
					kind={KIND}
					beat={beat + 1 / 2}
					theme={theme}
					origin="left"
					style={{width: TRACK * filled(part.value, whole), height: track, borderRadius: radius, backgroundColor: brand.accent}}
				/>
			</div>
			<Lines text={part.display} maxWidth={maxWidth} size="caption" weight="bold" color={brand.text} theme={theme} />
		</Enter>
	);
};

export const Share = ({content, theme}: SceneProps<Content>) => {
	const {brand, spacing} = theme;
	const width = column(null);
	const heading = fit(width, 'heading', theme);
	return (
		<AbsoluteFill>
			<SceneText image={null} width={width} align="left" stretch gap={spacing[2]}>
				<Enter kind={KIND} beat={0} theme={theme}>
					<Lines text={content.title} maxWidth={heading} size="heading" weight="bold" color={brand.text} theme={theme} />
				</Enter>
				<Enter kind={KIND} beat={1 / 2} theme={theme}>
					<Lines text={content.whole.display} maxWidth={heading} size="heading" weight="bold" color={brand.accent} theme={theme} />
				</Enter>
				{content.parts.map((part, i) => (
					<Row key={i} part={part} whole={content.whole.value} beat={1 + i / 2} theme={theme} />
				))}
			</SceneText>
		</AbsoluteFill>
	);
};
