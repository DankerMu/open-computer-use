// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: degueba/onda 3c814051269597b31fee1603bef7ccfb93d091b6 registry/components/stagger-group/StaggerGroup.tsx MIT
//
// The report's table (task 4.5): a title over a grid of equal columns, the
// row labels' column first and then the scene's columns, with a header row
// and one row per row the scene names. Only the choreography comes from the
// source above, no code: after the title, the rows fade in and rise one
// after another, all within the kit's entrance. Onda has no table
// component.
//
// Every cell is its display as reportContent gives it from resolveTable,
// drawn verbatim: nothing formats a cell again, and number and text cells
// share one colour and weight. An empty cell is an em dash (U+2014) in
// brand.dim, a Mark, so it is no marked text. The title is brand.text,
// bold, at heading size; the header row brand.dim, bold; the row labels and
// cells brand.text. A table has no image layout; the report schema refuses
// an image on it, so the prop is accepted and unused.
//
// The arithmetic, with fit(px, size) = ⌊px / size⌋ − 2 at the theme's sizes
// (heading 64, body 48) and line height 1.4, in TEXT_BOX (1728 × 784):
//   - the title at heading on its own row: fit(1728) = 25, above its limit
//     of 12;
//   - a table of c columns (1–3) draws c + 1 grid columns of 1728 / (c + 1)
//     px from x 96: 864, 576 and 432. Each string is one line of body text
//     at its column's left edge, in a box of fit(column) + 2 em, exactly
//     its column (18, 12 and 9 em); validation holds every label header,
//     column header, row label and cell display to min(12, fit(column)) =
//     12, 10 and 7 code points, so none wraps;
//   - height: the title, a 32 px gap, then the header row and at most five
//     rows of 67.2 px, 16 px apart: 89.6 + 32 + 6 × 67.2 + 5 × 16 = 604.8
//     of 784.

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Enter, Lines, Mark, SceneText, column, fit} from './layout.tsx';
import type {SceneProps, Theme} from './layout.tsx';

const KIND = 'table';
const EMPTY = '—';

type Row = {label: string; cells: Array<string | null>};
type Content = {title: string; labelHeader: string; columns: string[]; rows: Row[]};

// One grid row: each string in its own column `width` px wide, an empty
// cell (null) as the dim dash.
const GridRow = ({texts, width, header, beat, theme}: {texts: Array<string | null>; width: number; header: boolean; beat: number; theme: Theme}) => {
	const {brand} = theme;
	const maxWidth = fit(width, 'body', theme);
	return (
		<Enter kind={KIND} beat={beat} theme={theme} style={{display: 'flex', flexDirection: 'row'}}>
			{texts.map((text, j) => (
				<div key={j} style={{width, flexShrink: 0}}>
					{text === null ? (
						<Mark text={EMPTY} size="body" color={brand.dim} theme={theme} />
					) : (
						<Lines
							text={text}
							maxWidth={maxWidth}
							size="body"
							weight={header ? 'bold' : 'regular'}
							color={header ? brand.dim : brand.text}
							theme={theme}
						/>
					)}
				</div>
			))}
		</Enter>
	);
};

export const Table = ({content, theme}: SceneProps<Content>) => {
	const {brand, spacing} = theme;
	const width = column(null);
	const cell = width / (content.columns.length + 1);
	return (
		<AbsoluteFill>
			<SceneText image={null} width={width} align="left" stretch gap={spacing[3]}>
				<Enter kind={KIND} beat={0} theme={theme}>
					<Lines text={content.title} maxWidth={fit(width, 'heading', theme)} size="heading" weight="bold" color={brand.text} theme={theme} />
				</Enter>
				<div style={{display: 'flex', flexDirection: 'column', gap: spacing[1]}}>
					<GridRow texts={[content.labelHeader, ...content.columns]} width={cell} header beat={1 / 2} theme={theme} />
					{content.rows.map((row, i) => (
						<GridRow key={i} texts={[row.label, ...row.cells]} width={cell} header={false} beat={1 + i / 2} theme={theme} />
					))}
				</div>
			</SceneText>
		</AbsoluteFill>
	);
};
