// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: degueba/onda 3c814051269597b31fee1603bef7ccfb93d091b6 registry/components/progress-bar/ProgressBar.tsx MIT
//
// The report's target progress (task 4.3): a label, the percent of the
// target reached, a track filled to that share, and the actual and the
// target beneath it. Only the choreography comes from the source above, no
// code: a solid accent fill grows from the track's left end on the smooth
// spring, without overshoot, and never past the track's end; the label and
// the percent land before it and the two figures settle after it, all
// within the kit's entrance.
//
// The percent is resolveProgress's display and each figure its `display`,
// the data module's text, drawn verbatim. Over 100% the fill is full and
// the percent the real one (106.4%); the fill covers clamp(actual.value /
// target.value, 0, 1) of the track, and nothing when that ratio is not
// finite. A target progress has no image layout; the report schema refuses
// an image on it, so the prop is accepted and unused.
//
// The arithmetic, with fit(px, size) = ⌊px / size⌋ − 2 at the theme's sizes
// (title 96, heading 64, body 48) and line height 1.4, in TEXT_BOX
// (1728 × 784):
//   - the label at heading, fit(1728) = 25, above its limit of 12;
//   - the percent at title, fit(1728) = 16, above the figure limit of 12;
//   - the track, 24 px high, spans TEXT_BOX from x 96 to 1824;
//   - two columns of 840 px, 48 px apart (840 + 48 + 840 = 1728): the
//     actual on the left and the target on the right, each its item label
//     and its display on two body lines, fit(840) = 15, above both limits
//     of 12;
//   - height: 89.6 + 134.4 + 24 + 2 × 67.2 and three 48 px gaps make 526.4
//     of 784.

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Enter, Grow, Lines, SceneText, column, fit} from './layout.tsx';
import type {SceneProps, Theme} from './layout.tsx';

const KIND = 'target-progress';
const SIDE = 840;

type Side = {label: string; display: string; value: number};
type Content = {label: string; percent: string; actual: Side; target: Side};

// The share of the track the fill covers.
const filled = (actual: number, target: number) => {
	const ratio = actual / target;
	return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
};

const Figure = ({side, beat, theme}: {side: Side; beat: number; theme: Theme}) => {
	const {brand} = theme;
	const maxWidth = fit(SIDE, 'body', theme);
	return (
		<Enter kind={KIND} beat={beat} theme={theme} style={{width: SIDE, flexShrink: 0}}>
			<Lines text={side.label} maxWidth={maxWidth} size="body" color={brand.dim} theme={theme} />
			<Lines text={side.display} maxWidth={maxWidth} size="body" weight="bold" color={brand.text} theme={theme} />
		</Enter>
	);
};

export const TargetProgress = ({content, theme}: SceneProps<Content>) => {
	const {brand, spacing} = theme;
	const width = column(null);
	const track = spacing[2];
	const radius = spacing[0] / 2;
	return (
		<AbsoluteFill>
			<SceneText image={null} width={width} align="left" stretch gap={spacing[4]}>
				<Enter kind={KIND} beat={0} theme={theme}>
					<Lines text={content.label} maxWidth={fit(width, 'heading', theme)} size="heading" weight="bold" color={brand.text} theme={theme} />
				</Enter>
				<Enter kind={KIND} beat={1 / 2} theme={theme}>
					<Lines text={content.percent} maxWidth={fit(width, 'title', theme)} size="title" weight="bold" color={brand.accent} theme={theme} />
				</Enter>
				<div style={{width, height: track, flexShrink: 0, borderRadius: radius, backgroundColor: brand.surface2}}>
					<Grow
						kind={KIND}
						beat={1}
						theme={theme}
						origin="left"
						style={{
							width: width * filled(content.actual.value, content.target.value),
							height: track,
							borderRadius: radius,
							backgroundColor: brand.accent,
						}}
					/>
				</div>
				<div style={{display: 'flex', flexDirection: 'row', gap: spacing[4]}}>
					<Figure side={content.actual} beat={3 / 2} theme={theme} />
					<Figure side={content.target} beat={2} theme={theme} />
				</div>
			</SceneText>
		</AbsoluteFill>
	);
};
