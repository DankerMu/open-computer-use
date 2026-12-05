// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: degueba/onda 3c814051269597b31fee1603bef7ccfb93d091b6 registry/components/stat-card/StatCard.tsx MIT
//
// The report's KPI grid (task 4.3): two to four rows stacked top to bottom,
// each a figure with its label and, when the row has one, its compare item.
// Only the choreography comes from the source above, no code: in each row
// the figure lands first and its label and compare follow half a beat
// later, the rows a beat apart, all within the kit's entrance.
//
// Each figure is its `display`, the data module's text with its unit,
// drawn verbatim; so is the compare item's `display`, whose sign is the
// only mark of direction: no arrow, no colour by sign and no added text. A
// KPI grid has no image layout; the report schema refuses an image on it,
// so the prop is accepted and unused.
//
// The arithmetic, with fit(px, size) = ⌊px / size⌋ − 2 at the theme's sizes
// (heading 64, body 48, caption 36) and line height 1.4, in TEXT_BOX
// (1728 × 784):
//   - a row is a 480 px left column, a 48 px gap and a 1200 px right
//     column: 480 + 48 + 1200 = 1728;
//   - the left column holds the row's label at body: fit(480) = 8, the
//     kpi-grid label limit;
//   - the right column holds the figure at heading on one line: fit(1200) =
//     16, above the 12-code-point figure limit; below it, the compare
//     item's label and display at caption, each in a 504 px box (fit 12,
//     the item label and figure limits) 24 px apart: 504 + 24 + 504 = 1032,
//     within 1200;
//   - a row is 89.6 + 50.4 = 140 px tall, and four rows with 48 px gaps
//     take 4 × 140 + 3 × 48 = 704 of 784.

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Enter, Lines, SceneText, column, fit} from './layout.tsx';
import type {SceneProps, Theme} from './layout.tsx';

const KIND = 'kpi-grid';
const LABEL = 480;
const FIGURE = 1200;
const COMPARE = 504;

type Item = {label: string; display: string; compare?: {label: string; display: string}};
type Content = {items: Item[]};

const Row = ({item, beat, theme}: {item: Item; beat: number; theme: Theme}) => {
	const {brand, spacing} = theme;
	return (
		<div style={{display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: spacing[4]}}>
			<Enter kind={KIND} beat={beat + 1 / 2} theme={theme} style={{width: LABEL, flexShrink: 0}}>
				<Lines text={item.label} maxWidth={fit(LABEL, 'body', theme)} size="body" color={brand.text} theme={theme} />
			</Enter>
			<div style={{width: FIGURE, flexShrink: 0, display: 'flex', flexDirection: 'column'}}>
				<Enter kind={KIND} beat={beat} theme={theme}>
					<Lines text={item.display} maxWidth={fit(FIGURE, 'heading', theme)} size="heading" weight="bold" color={brand.accent} theme={theme} />
				</Enter>
				{item.compare === undefined ? null : (
					<Enter kind={KIND} beat={beat + 1 / 2} theme={theme} style={{display: 'flex', flexDirection: 'row', gap: spacing[2]}}>
						<Lines text={item.compare.label} maxWidth={fit(COMPARE, 'caption', theme)} size="caption" color={brand.dim} theme={theme} />
						<Lines text={item.compare.display} maxWidth={fit(COMPARE, 'caption', theme)} size="caption" color={brand.dim} theme={theme} />
					</Enter>
				)}
			</div>
		</div>
	);
};

export const KpiGrid = ({content, theme}: SceneProps<Content>) => {
	const {spacing} = theme;
	return (
		<AbsoluteFill>
			<SceneText image={null} width={column(null)} align="left" stretch gap={spacing[4]}>
				{content.items.map((item, i) => (
					<Row key={i} item={item} beat={i} theme={theme} />
				))}
			</SceneText>
		</AbsoluteFill>
	);
};
