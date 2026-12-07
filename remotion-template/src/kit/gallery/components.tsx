// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The gallery's candidate components, one map per preset of
// src/kit/presets.ts, each keyed by its catalog's ids (task 4.1; per preset
// since issue #966). An approved candidate enters src/kit/render/registry.ts
// by importing the same component from here. The gallery refuses a key the
// preset's catalog lacks, and a catalog id without a key. The explainer's
// map: batch 4.2 adds the six scenes of src/kit/scenes/, batch 4.3 the next
// four and batch 4.4 the last three, in catalog order. The report's (task
// 4.2, batch A): the cover, and the explainer's KeyNumber, Summary and
// EndCard under the same identifiers as the explainer map's entries, which
// the report gallery renders with report props; batch B (task 4.3) adds
// KpiGrid, TargetProgress and Share, batch C (task 4.4) the explainer's
// Chart under three keys, trend, ranking and chart, batch D (task 4.5)
// Table, and batch E (task 4.6) the explainer's Comparison, ConceptCard,
// ProcessSteps, Timeline and ImageCallouts under the explainer map's
// identifiers. In REPORT_CANDIDATES order, as the report catalog.

import type React from 'react';
import {CauseEffect} from '../scenes/CauseEffect.tsx';
import {Chart} from '../scenes/Chart.tsx';
import {Comparison} from '../scenes/Comparison.tsx';
import {ConceptCard} from '../scenes/ConceptCard.tsx';
import {Cover} from '../scenes/Cover.tsx';
import {DefinitionQuote} from '../scenes/DefinitionQuote.tsx';
import {EndCard} from '../scenes/EndCard.tsx';
import {Hook} from '../scenes/Hook.tsx';
import {ImageCallouts} from '../scenes/ImageCallouts.tsx';
import {KeyNumber} from '../scenes/KeyNumber.tsx';
import {KpiGrid} from '../scenes/KpiGrid.tsx';
import {ProcessSteps} from '../scenes/ProcessSteps.tsx';
import {Question} from '../scenes/Question.tsx';
import {Share} from '../scenes/Share.tsx';
import {Summary} from '../scenes/Summary.tsx';
import {Table} from '../scenes/Table.tsx';
import {TargetProgress} from '../scenes/TargetProgress.tsx';
import {Timeline} from '../scenes/Timeline.tsx';

export const components: Record<string, Record<string, React.ComponentType<any>>> = {
	explainer: {
		hook: Hook,
		question: Question,
		'concept-card': ConceptCard,
		'definition-quote': DefinitionQuote,
		summary: Summary,
		'end-card': EndCard,
		'process-steps': ProcessSteps,
		'cause-effect': CauseEffect,
		comparison: Comparison,
		timeline: Timeline,
		'key-number': KeyNumber,
		chart: Chart,
		'image-callouts': ImageCallouts,
	},
	report: {
		cover: Cover,
		'kpi-grid': KpiGrid,
		'target-progress': TargetProgress,
		share: Share,
		trend: Chart,
		ranking: Chart,
		table: Table,
		'key-number': KeyNumber,
		chart: Chart,
		comparison: Comparison,
		'concept-card': ConceptCard,
		'process-steps': ProcessSteps,
		timeline: Timeline,
		'image-callouts': ImageCallouts,
		summary: Summary,
		'end-card': EndCard,
	},
};
