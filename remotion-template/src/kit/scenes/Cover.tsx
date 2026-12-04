// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: degueba/onda 3c814051269597b31fee1603bef7ccfb93d091b6 registry/components/title-card/TitleCard.tsx MIT
//
// The report's cover (task 4.2): its title, subject and period on three
// lines, at the title, heading and body sizes, centred in TEXT_BOX. Only
// the choreography comes from the source above, no code: the title lands
// first, an accent rule draws in beneath it, and the subject and the period
// follow as two calm beats, all within the kit's entrance. A cover has no
// image layout; the report schema refuses an image on it, so the prop is
// accepted and unused. At the theme's sizes TEXT_BOX holds 16 code points
// of title, 25 of heading and 34 of body on one line, above the cover's
// limits of 16, 12 and 12.

import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Enter, Grow, Lines, SceneText, column, fit} from './layout.tsx';
import type {SceneProps} from './layout.tsx';

const KIND = 'cover';

type Content = {title: string; subject: string; period: string};

export const Cover = ({content, theme}: SceneProps<Content>) => {
	const {brand, spacing} = theme;
	const width = column(null);
	return (
		<AbsoluteFill>
			<SceneText image={null} width={width} align="center" gap={spacing[4]}>
				<Enter kind={KIND} beat={0} theme={theme}>
					<Lines
						text={content.title}
						maxWidth={fit(width, 'title', theme)}
						size="title"
						weight="bold"
						color={brand.text}
						align="center"
						theme={theme}
					/>
				</Enter>
				<Grow
					kind={KIND}
					beat={1}
					theme={theme}
					origin="center"
					style={{width: spacing[7], height: spacing[0], borderRadius: spacing[0], backgroundColor: brand.accent}}
				/>
				<Enter kind={KIND} beat={2} theme={theme}>
					<Lines
						text={content.subject}
						maxWidth={fit(width, 'heading', theme)}
						size="heading"
						weight="bold"
						color={brand.accent}
						align="center"
						theme={theme}
					/>
				</Enter>
				<Enter kind={KIND} beat={3} theme={theme}>
					<Lines
						text={content.period}
						maxWidth={fit(width, 'body', theme)}
						size="body"
						color={brand.dim}
						align="center"
						theme={theme}
					/>
				</Enter>
			</SceneText>
		</AbsoluteFill>
	);
};
