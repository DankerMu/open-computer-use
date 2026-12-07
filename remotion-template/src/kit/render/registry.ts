// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The scene component of each script kind: `custom`, each explainer catalog
// candidate's kind taken by import from the gallery's explainer components,
// in catalog order, and the report's cover (task 4.2), kpi-grid,
// target-progress and share (task 4.3), trend and ranking (task 4.4) and
// table (task 4.5) from its report components: the same function objects
// the gallery rendered and the user approved. No copy and no wrapper. A
// kind the two presets share (the report chart among them, and
// comparison, concept-card, process-steps, timeline and image-callouts,
// approved for the report in task 4.6) keeps one entry, from the
// explainer map, which holds the same identifier as the report map
// (tests/registry-approvals.test.mjs binds them). The renderer refuses any
// other kind, naming the scene.

import type React from 'react';
import {components} from '../gallery/components.tsx';
import {CustomScene} from './CustomScene.tsx';

export type Registry = Record<string, React.ComponentType<any>>;

export const registry: Registry = {
	custom: CustomScene,
	'hook': components.explainer['hook'],
	'question': components.explainer['question'],
	'concept-card': components.explainer['concept-card'],
	'definition-quote': components.explainer['definition-quote'],
	'summary': components.explainer['summary'],
	'end-card': components.explainer['end-card'],
	'process-steps': components.explainer['process-steps'],
	'cause-effect': components.explainer['cause-effect'],
	'comparison': components.explainer['comparison'],
	'timeline': components.explainer['timeline'],
	'key-number': components.explainer['key-number'],
	'chart': components.explainer['chart'],
	'image-callouts': components.explainer['image-callouts'],
	'cover': components.report['cover'],
	'kpi-grid': components.report['kpi-grid'],
	'target-progress': components.report['target-progress'],
	'share': components.report['share'],
	'trend': components.report['trend'],
	'ranking': components.report['ranking'],
	'table': components.report['table'],
};
