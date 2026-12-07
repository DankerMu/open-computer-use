// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The gallery's candidate catalog (task 4.1). Tasks 4.2–4.4 add each
// candidate here and its component, under the same id, to components.tsx;
// the gallery renders every sample in both theme candidates. Imports only
// .mjs and .ts files, so Node and the bundle both import it.
//
// Batches 4.2, 4.3 (process steps, cause and effect, comparison and
// timeline, appended after 4.2's six) and 4.4 (key number, chart and image
// with callouts, appended after 4.3's four): one candidate per kind, its id
// the kind and its source the scene file. Its minimum length and entrance are read from
// bin/scene-timing.mjs, their one home. Each candidate has three samples:
//   - max: every content field at its LIMITS.content length, in Han text
//     ending in a full-width closing mark, every list at its maximum (the
//     fields of the objects in batch 4.3's lists and sides included), over a
//     150-frame timing whose narration (one sentence, blocks [0, 60) and
//     [62, 130)) ends at 130;
//   - image: max with the image sample.png;
//   - min: the required fields only, two Han characters each, every list at
//     its minimum, as long as the minimum, narrated in one block up to
//     minFrames − 20 (the end card's has no narration).
// Batch 4.4's numbers are not text: `value` takes the widest number the
// kit formats in 8 code points, -99999999 (-9999.9万), in max. Its extra
// samples, after these three:
//   - key-number: wan and yi, min at 12345 and 123456789, the spec's number
//     scenario (1.2万 and 1.2亿, beside min's unchanged 9999);
//   - chart: line-max, line-image and line-min, the three bar samples drawn
//     as a line, so one decision covers both types.
// image-callouts requires an image, so all three of its samples carry
// sample.png: max holds three callouts at the corners (0, 0), (1, 0) and
// (1, 1), where the zoom cannot grow (S = 1); image the same labels inside
// the picture, spread so the zoom reaches S_MAX and every marker visibly
// tracks it; min one callout at the corner (0, 0), the zoom's focus. No
// callout lies within 0.15 of the image's centre on both axes, so no marker
// covers the centre patch.
//
// The report's catalog (task 4.2, batch A): cover, key-number, summary and
// end-card, ids equal to kinds, each sample's content the props its
// component receives (a key-number's display, not a figure id), which the
// report props schema of catalog-rules.ts checks. Samples, on the same
// timings:
//   - max: every field at its report limit in Han text ending in a
//     full-width closing mark, except a key-number's display, whose 12 code
//     points are the figure limit as digits and a unit;
//   - image: max with sample.png, for key-number, summary and end-card (a
//     cover has no image layout);
//   - min: the required fields only, two characters each;
//   - long, for key-number: the 12-code-point display -1234567.8万元.
// Batch B (task 4.3) adds kpi-grid, target-progress and share after the
// cover, in REPORT_CANDIDATES order, with no image sample (none has an
// image layout). Their max samples hold every list at its maximum, every
// label at its limit in Han characters and every display and percent at
// the 12-code-point figure limit, except where the fixture fixes a value:
//   - kpi-grid: max, 4 items, one compare display negative; min, 2 items
//     without compare;
//   - target-progress: max at 100.7%; min; over, 106.4% (1064 of 1000);
//     zero, an actual of 0 (0%); negative, -53 of 1000 (-5.3%). Each
//     percent is resolveProgress's display of its two values;
//   - share: max, 5 parts; min, 2 parts; over-whole, one part above the
//     whole; whole-zero, a whole of 0; whole-negative, a whole of -1.
// Batch C (task 4.4) adds trend and ranking after share and the report
// chart after key-number, all three drawn by Chart, with no image sample.
// Each point is {label, display, value}, its display a number text and a
// unit and its value that text's number, as the data module gives them; a
// trend highlights its last point, and a ranking's points descend. Labels
// and displays reach the series fit (bin/script-schema.mjs LINE_FIT) at
// max: 6 and 12 code points in bars, 4 and 4 in a line of 8.
//   - trend: bar-max, 8 bars whose latest is not the largest; line-max, 8
//     line points, the same; line-6, 6 line points of 6 code points; min,
//     2 line points; bar-near, 980, 1000 and 990; negative, bars of mixed
//     sign, the latest negative;
//   - ranking: max, 8 points; min, 3; near, 1000, 990 and 980; negative,
//     mixed sign;
//   - chart: bar-max, 8 bars, one negative; line-max, 8 line points; min,
//     2 bars; near, bars of 1000, 990 and 980.
// Batch D (task 4.5) adds the table after ranking, with no image sample.
// Each cell is its display as reportContent gives it (a number cell's text
// and unit, a text cell's text) or null for an empty cell. Every grid
// string (the label header, the column headers, the row labels and the
// cells) reaches the table fit (bin/script-schema.mjs TABLE_FIT), and the
// title its limit of 12 code points:
//   - max: 3 columns × 5 rows at 7 code points, with a % number, text cells
//     and one empty cell;
//   - min: 1 column × 1 row;
//   - two: 2 columns × 5 rows at 10 code points;
//   - one: 1 column × 5 rows at 12 code points.
// Batch E (task 4.6) adds the explainer's comparison, concept-card,
// process-steps, timeline and image-callouts after the report chart, in
// REPORT_CANDIDATES order, with report content (a sales report) as a
// report scene's expanded content holds it. No sample shows a figure, and
// an Arabic digit appears only in a period token (a timeline year), so
// every string passes the placeholder rule:
//   - the four text kinds: max, every field at its LIMITS.report.content
//     length and every list at its maximum, in Han text ending in a
//     full-width closing mark but the timeline's years, each an 8-code-point
//     period token (2026年1月份); image, max with sample.png; min, the
//     required fields only, two code points each (a timeline year 7月),
//     every list at its minimum;
//   - image-callouts: max, image and min with sample.png, placed as the
//     explainer's (calloutsCandidate), its labels at 10 code points.
// Every text within a sample is distinct, so each marks once.

import {ENTRANCE_FRAMES, MIN_SCENE_FRAMES} from '../../../bin/scene-timing.mjs';
import type {Candidate, Sample, Timing} from './catalog-rules.ts';

export type {Candidate} from './catalog-rules.ts';
export {validateCatalog} from './catalog-rules.ts';

// gallery/public/images/sample.png, which bin/gallery.mjs serves when the
// project has no public/: a 1280×960 two-colour gradient with a flat
// 192×192 orange patch at its centre, made by the workspace image's ffmpeg
// (6.1.1) from lavfi sources alone:
//   ffmpeg -nostdin -v error \
//     -f lavfi -i "gradients=s=1280x960:c0=0x123B5E:c1=0x3E8E9E:x0=0:y0=0:x1=1280:y1=960:n=2:d=1:r=1" \
//     -f lavfi -i "color=c=0xFF8C1A:s=192x192:d=1:r=1" \
//     -filter_complex "[0][1]overlay=(W-w)/2:(H-h)/2,format=rgb24" -frames:v 1 sample.png
// Its centre differs from every brand slot of the kit's theme; its 4:3 shape
// shows how `contain` letterboxes it in the square panel.
const SAMPLE_IMAGE = 'sample.png';

const MIN_FRAMES: Record<string, number> = MIN_SCENE_FRAMES;
const ENTRANCE: Record<string, number> = ENTRANCE_FRAMES;

const MAX_TIMING: Timing = {
	durationInFrames: 150,
	narrationEndFrame: 130,
	sentences: [
		{
			blocks: [
				{text: '我们先来看一个现象', startFrame: 0, endFrame: 60},
				{text: '再想想它背后的原理', startFrame: 62, endFrame: 130},
			],
		},
	],
};

function minTiming(minFrames: number, narrated: boolean): Timing {
	if (!narrated) return {durationInFrames: minFrames, narrationEndFrame: 0, sentences: []};
	const end = minFrames - 20;
	return {durationInFrames: minFrames, narrationEndFrame: end, sentences: [{blocks: [{text: '简短的一句旁白', startFrame: 0, endFrame: end}]}]};
}

type Content = Record<string, unknown>;

// A candidate of `kind` with the samples that `samples` builds from the
// max and min timings of its kind.
function entry(kind: string, file: string, samples: (timing: {max: Timing; min: Timing}) => Sample[]): Candidate {
	const minFrames = MIN_FRAMES[kind];
	return {
		id: kind,
		kind,
		source: `src/kit/scenes/${file}.tsx`,
		minFrames,
		entranceFrames: ENTRANCE[kind],
		samples: samples({max: MAX_TIMING, min: minTiming(minFrames, kind !== 'end-card')}),
	};
}

// The three samples of batches 4.2 and 4.3, and `extra` after them.
function candidate(kind: string, file: string, max: Content, min: Content, extra: (min: Sample) => Sample[] = () => []): Candidate {
	return entry(kind, file, (timing) => {
		const minSample: Sample = {id: 'min', content: min, image: null, timing: timing.min};
		return [
			{id: 'max', content: max, image: null, timing: timing.max},
			{id: 'image', content: max, image: SAMPLE_IMAGE, timing: timing.max},
			minSample,
			...extra(minSample),
		];
	});
}

// Batch 4.4's chart: the bar samples, then each drawn as a line.
function chart(max: Content, min: Content): Candidate {
	const base = candidate('chart', 'Chart', max, min);
	const asLine = (s: Sample): Sample => ({...s, id: `line-${s.id}`, content: {...s.content, type: 'line'}});
	return {...base, samples: [...base.samples, ...base.samples.map(asLine)]};
}

// The image-callouts candidate, in either catalog: max, image and min, all
// with sample.png, `labels` placed at the corners in max and spread inside
// the picture in image, and min's one callout `min` at the corner (0, 0).
function calloutsCandidate(labels: string[], min: string): Candidate {
	return entry('image-callouts', 'ImageCallouts', (timing) => {
		const at = (points: Array<[number, number]>) => ({callouts: points.map(([x, y], i) => ({x, y, label: labels[i]}))});
		return [
			{id: 'max', content: at([[0, 0], [1, 0], [1, 1]]), image: SAMPLE_IMAGE, timing: timing.max},
			{id: 'image', content: at([[0.2, 0.25], [0.8, 0.3], [0.3, 0.9]]), image: SAMPLE_IMAGE, timing: timing.max},
			{id: 'min', content: {callouts: [{x: 0, y: 0, label: min}]}, image: SAMPLE_IMAGE, timing: timing.min},
		];
	});
}

export const candidates: Candidate[] = [
	candidate(
		'hook',
		'Hook',
		{title: '为什么筷子插进水里看起来会折断？', subtitle: '跟着一束光线走进水中看看它在水面发生了什么变化。'},
		{title: '折射'},
	),
	candidate('question', 'Question', {question: '为什么插进水里的筷子看起来像是在水面处被折断了？'}, {question: '为何'}),
	candidate(
		'concept-card',
		'ConceptCard',
		{
			kicker: '光学的核心概念：',
			title: '光线斜射进入另一种介质。',
			points: [
				'光在不同介质中的传播速度不一样，',
				'速度改变让光的传播方向发生偏折，',
				'从空气进入水中时光线会靠近法线，',
				'入射角越大折射后偏折也就越明显。',
			],
			conclusion: '所以水中的筷子看起来像是在水面处被折断。',
		},
		{title: '折射', points: ['偏折']},
	),
	candidate(
		'definition-quote',
		'DefinitionQuote',
		{
			term: '斯涅尔折射定律概述：',
			text: '入射角正弦与折射角正弦之比等于光在两种介质中速度之比且对给定的两种介质恒定不变。',
			source: '荷兰数学家斯涅尔一六二一年提出。',
		},
		{term: '折射', text: '偏折'},
	),
	candidate(
		'summary',
		'Summary',
		{
			points: [
				'光在不同介质中传播速度各不相同。',
				'速度变化使光的传播方向发生偏折。',
				'斜射时入射角越大偏折也就越明显。',
				'生活中的许多光学现象都源自折射。',
			],
		},
		{points: ['折射']},
	),
	candidate(
		'end-card',
		'EndCard',
		{title: '感谢观看我们下期再一起探索光学！', subtitle: '关注我们获取更多有趣的科学知识和精彩的实验视频。'},
		{title: '再见'},
	),
	candidate(
		'process-steps',
		'ProcessSteps',
		{
			steps: [
				{label: '光线照射到水面，', detail: '光从空气中斜着射向平静的水面上，'},
				{label: '一部分光被反射，', detail: '按照反射定律这部分光返回到空气，'},
				{label: '其余的光进入水，', detail: '另一部分光穿过界面进入到水中去，'},
				{label: '光速变慢方向偏，', detail: '水中光速较慢使传播方向靠近法线，'},
				{label: '人眼看到了虚像。', detail: '人眼沿折射光的反向延长线看到像。'},
			],
		},
		{steps: [{label: '入射'}, {label: '折射'}]},
	),
	candidate(
		'cause-effect',
		'CauseEffect',
		{cause: '光从空气斜射进入水中时速度变慢，', effect: '光的传播方向偏折使筷子看似折断。', link: '于是改变了方向，'},
		{cause: '减速', effect: '偏折'},
	),
	candidate(
		'comparison',
		'Comparison',
		{
			left: {
				title: '光在空气中传播，',
				points: ['光速接近每秒三十万千米，', '介质稀疏对光的阻碍较小，', '光线沿着直线前进不偏折，', '折射率约等于一作为参照，'],
			},
			right: {
				title: '光在水中传播时，',
				points: ['光速约为空气的四分之三，', '介质致密对光的阻碍较大，', '斜射时光线向法线方向偏，', '折射率约为一点三三左右，'],
			},
		},
		{left: {title: '空气', points: ['较快']}, right: {title: '水中', points: ['较慢']}},
	),
	candidate(
		'timeline',
		'Timeline',
		{
			events: [
				{year: '公元前三世纪时，', label: '欧几里得研究光沿直线走，', detail: '他在光学一书中提出了光线的概念，'},
				{year: '公元二世纪前后，', label: '托勒密测量入射与折射角，', detail: '他列表记录了光从空气射入水的角，'},
				{year: '公元九八四年时，', label: '伊本萨赫勒写出折射规律，', detail: '他的论文用几何方法描述透镜聚光，'},
				{year: '公元一六二一年，', label: '斯涅尔总结出了折射定律，', detail: '他发现入射角与折射角的正弦成比，'},
				{year: '公元一六三七年，', label: '笛卡尔发表折射正弦定律，', detail: '他在屈光学中独立发表了这一定律，'},
				{year: '公元一六六二年，', label: '费马提出了最短时间原理。', detail: '他用最短时间原理推导出折射定律。'},
			],
		},
		{events: [{year: '古代', label: '观察'}, {year: '近代', label: '定律'}]},
	),
	candidate(
		'key-number',
		'KeyNumber',
		{value: -99999999, unit: '千焦耳，', label: '这一化学反应过程的焓变。'},
		{value: 9999, label: '人数'},
		(min) => [
			{...min, id: 'wan', content: {...min.content, value: 12345}},
			{...min, id: 'yi', content: {...min.content, value: 123456789}},
		],
	),
	chart(
		{
			type: 'bar',
			title: '各地区年度能量收支变化，',
			unit: '千瓦时，',
			points: [
				{label: '东部沿海区，', value: 87654321},
				{label: '西部高原区，', value: -99999999},
				{label: '南方丘陵区，', value: 45000000},
				{label: '北方平原区，', value: 0},
				{label: '中部盆地区，', value: -23000000},
				{label: '东北林业区，', value: 61234567},
				{label: '西南山地区，', value: 123456},
				{label: '西北荒漠区。', value: 30000000},
			],
		},
		{type: 'bar', title: '对比', points: [{label: '甲地', value: 36}, {label: '乙地', value: 64}]},
	),
	calloutsCandidate(['入射光线照到水面上，', '折射光线进入水中去，', '水中的筷子看似折断。'], '水面'),
];

// A report candidate of `kind`: max, image (unless `image` is false), min,
// then `extra`, built from the max timing.
function reportCandidate(kind: string, file: string, max: Content, min: Content, {image = true, extra = [] as Array<[string, Content]>} = {}): Candidate {
	return entry(kind, file, (timing) => [
		{id: 'max', content: max, image: null, timing: timing.max},
		...(image ? [{id: 'image', content: max, image: SAMPLE_IMAGE, timing: timing.max}] : []),
		{id: 'min', content: min, image: null, timing: timing.min},
		...extra.map(([id, content]) => ({id, content, image: null, timing: timing.max})),
	]);
}

// A point as the data module resolves it: its display is `text` and
// `unit`, its value the text's number.
const point = (label: string, text: string, unit = '万元') => ({label, display: `${text}${unit}`, value: Number(text)});
const points = (labels: string[], texts: string[], unit?: string) => labels.map((label, i) => point(label, texts[i], unit));
const trend = (type: string, title: string, shown: Content[]) => ({type, title, points: shown, highlight: shown.length - 1});
const SIX = ['一月份销售额', '二月份销售额', '三月份销售额', '四月份销售额', '五月份销售额', '六月份销售额', '七月份销售额', '八月份销售额'];
const NEAR = ['华东', '华南', '华北'];

// A report candidate that Chart draws, its samples [id, content] in order,
// each on the max timing but min.
function chartCandidate(kind: string, samples: Array<[string, Content]>): Candidate {
	return entry(kind, 'Chart', (timing) => samples.map(([id, content]) => ({id, content, image: null, timing: id === 'min' ? timing.min : timing.max})));
}

const reportCandidates: Candidate[] = [
	reportCandidate(
		'cover',
		'Cover',
		{title: '华东销售部二〇二六年三季度汇报。', subject: '华东大区销售与推广部门。', period: '二〇二六年七月至九月末。'},
		{title: '汇报', subject: '销售', period: '三季'},
		{image: false},
	),
	reportCandidate(
		'kpi-grid',
		'KpiGrid',
		{
			items: [
				{label: '全年累计销售金额', display: '12345678.9万元', compare: {label: '全年累计销售金额同比增长', display: '-1234567.8万元'}},
				{label: '新签合同金额总计', display: '98765432.1万元', compare: {label: '新签合同金额同比增长幅度', display: '1234567.89万元'}},
				{label: '应收账款回收金额', display: '87654321.0万元', compare: {label: '应收账款回收金额同比变化', display: '2345678.91万元'}},
				{label: '期末库存商品金额', display: '76543210.9万元', compare: {label: '期末库存商品金额同比变化', display: '3456789.12万元'}},
			],
		},
		{items: [{label: '销售', display: '9万元'}, {label: '回款', display: '8万元'}]},
		{image: false},
	),
	reportCandidate(
		'target-progress',
		'TargetProgress',
		{
			label: '华东大区全年销售计划完成',
			percent: '100.7%',
			actual: {label: '华东大区全年实际销售金额', display: '12432098.7万元', value: 12432098.7},
			target: {label: '华东大区全年计划销售金额', display: '12345678.9万元', value: 12345678.9},
		},
		{label: '进度', percent: '90%', actual: {label: '实际', display: '9万元', value: 9}, target: {label: '计划', display: '10万元', value: 10}},
		{
			image: false,
			extra: [
				[
					'over',
					{
						label: '销售计划完成',
						percent: '106.4%',
						actual: {label: '实际销售额', display: '1064万元', value: 1064},
						target: {label: '计划销售额', display: '1000万元', value: 1000},
					},
				],
				[
					'zero',
					{
						label: '新品计划完成',
						percent: '0%',
						actual: {label: '新品销售额', display: '0万元', value: 0},
						target: {label: '新品计划', display: '500万元', value: 500},
					},
				],
				[
					'negative',
					{
						label: '利润计划完成',
						percent: '-5.3%',
						actual: {label: '实际利润', display: '-53万元', value: -53},
						target: {label: '计划利润', display: '1000万元', value: 1000},
					},
				],
			],
		},
	),
	reportCandidate(
		'share',
		'Share',
		{
			title: '各个大区全年销售金额构成',
			whole: {display: '12604927.2万元', value: 12604927.2},
			parts: [
				{label: '华东大区全年累计销售金额', display: '4567891.23万元', value: 4567891.23},
				{label: '华南大区全年累计销售金额', display: '3456789.12万元', value: 3456789.12},
				{label: '华北大区全年累计销售金额', display: '2345678.91万元', value: 2345678.91},
				{label: '华中大区全年累计销售金额', display: '1234567.89万元', value: 1234567.89},
				{label: '西南大区全年累计销售金额', display: '1000000.00万元', value: 1000000},
			],
		},
		{title: '构成', whole: {display: '10万元', value: 10}, parts: [{label: '甲区', display: '6万元', value: 6}, {label: '乙区', display: '4万元', value: 4}]},
		{
			image: false,
			extra: [
				[
					'over-whole',
					{
						title: '回款构成',
						whole: {display: '100万元', value: 100},
						parts: [{label: '华东回款', display: '120万元', value: 120}, {label: '华南回款', display: '30万元', value: 30}],
					},
				],
				[
					'whole-zero',
					{
						title: '新品构成',
						whole: {display: '0万元', value: 0},
						parts: [{label: '新品甲', display: '5万元', value: 5}, {label: '新品乙', display: '3万元', value: 3}],
					},
				],
				[
					'whole-negative',
					{
						title: '利润构成',
						whole: {display: '-1万元', value: -1},
						parts: [{label: '利润甲', display: '2万元', value: 2}, {label: '利润乙', display: '-3万元', value: -3}],
					},
				],
			],
		},
	),
	chartCandidate('trend', [
		[
			'bar-max',
			trend(
				'bar',
				'各月销售金额变化趋势一览',
				points(SIX, ['1023456.78', '1134567.89', '1245678.91', '1356789.12', '1467891.23', '1578912.34', '1689123.45', '1491234.56']),
			),
		],
		[
			'line-max',
			trend(
				'line',
				'月度销量走势',
				points(['一月销量', '二月销量', '三月销量', '四月销量', '五月销量', '六月销量', '七月销量', '八月销量'], ['41', '45', '52', '48', '57', '63', '69', '58']),
			),
		],
		[
			'line-6',
			trend(
				'line',
				'每周销售额走势',
				points(['第一周销售额', '第二周销售额', '第三周销售额', '第四周销售额', '第五周销售额', '第六周销售额'], ['1234', '1302', '1287', '1356', '1421', '1398']),
			),
		],
		['min', trend('line', '走势', points(['七月', '八月'], ['4', '5']))],
		['bar-near', trend('bar', '区域销售额', points(NEAR, ['980', '1000', '990']))],
		['negative', trend('bar', '季度利润', points(['一季度', '二季度', '三季度', '四季度'], ['120', '-35', '80', '-60']))],
	]),
	chartCandidate('ranking', [
		[
			'max',
			{
				type: 'bar',
				title: '各个大区全年销售金额排名',
				points: points(
					['华东大区销售', '华南大区销售', '华北大区销售', '华中大区销售', '西南大区销售', '西北大区销售', '东北大区销售', '港澳大区销售'],
					['9876543.21', '8765432.19', '7654321.98', '6543219.87', '5432198.76', '4321987.65', '3219876.54', '2198765.43'],
				),
			},
		],
		['min', {type: 'bar', title: '排名', points: points(['甲区', '乙区', '丙区'], ['9', '6', '3'])}],
		['near', {type: 'bar', title: '区域排名', points: points(NEAR, ['1000', '990', '980'])}],
		['negative', {type: 'bar', title: '门店利润排名', points: points(['甲店', '乙店', '丙店', '丁店'], ['150', '40', '-20', '-75'])}],
	]),
	reportCandidate(
		'table',
		'Table',
		{
			title: '各大区三季度经营明细一览',
			labelHeader: '大区与重点城市',
			columns: ['季度销售额万元', '全年计划完成率', '经营情况与备注'],
			rows: [
				{label: '华东大区上海市', cells: ['6301.25', '100.25%', '重点区域稳增长']},
				{label: '华南大区广州市', cells: ['2503.75', '93.125%', '新增门店已开业']},
				{label: '华北大区北京市', cells: ['1802.40', '87.375%', null]},
				{label: '华中大区武汉市', cells: ['1205.60', '78.625%', '同比小幅下降中']},
				{label: '西南大区成都市', cells: ['8040.50', '101.50%', '回款进度略滞后']},
			],
		},
		{title: '明细', labelHeader: '地区', columns: ['销售'], rows: [{label: '华东', cells: ['9']}]},
		{
			image: false,
			extra: [
				[
					'two',
					{
						title: '华东各城市季度销售明细表',
						labelHeader: '华东大区重点城市名称',
						columns: ['三季度销售额合计万元', '经营情况简要说明备注'],
						rows: [
							{label: '上海市浦东新区营业部', cells: ['2345678.91', '重点客户回款进度良好']},
							{label: '江苏省南京市营业总部', cells: ['1987654.32', '新开门店带动销售增长']},
							{label: '浙江省杭州市营业总部', cells: ['1765432.10', '部分大客户订单有延迟']},
							{label: '安徽省合肥市营业总部', cells: ['1234567.89', '线上渠道销售增长明显']},
							{label: '山东省济南市营业总部', cells: ['1098765.43', '库存周转天数有所下降']},
						],
					},
				],
				[
					'one',
					{
						title: '全国各大区三季度销售额表',
						labelHeader: '全国各个销售大区及其省份',
						columns: ['三季度累计销售计划完成率'],
						rows: [
							{label: '华东大区江浙沪皖鲁五省市', cells: ['98.76543210%']},
							{label: '华南大区粤桂琼闽四省区域', cells: ['87.65432109%']},
							{label: '华北大区京津冀晋蒙五省市', cells: ['76.54321098%']},
							{label: '华中大区豫鄂湘赣四省区域', cells: ['65.43210987%']},
							{label: '西南大区川渝云贵藏五省市', cells: ['104.3210987%']},
						],
					},
				],
			],
		},
	),
	reportCandidate(
		'key-number',
		'KeyNumber',
		{display: '1234567890万元', label: '三季度华东地区的销售额。'},
		{display: '9元', label: '人数'},
		{extra: [['long', {display: '-1234567.8万元', label: '年度净利润'}]]},
	),
	chartCandidate('chart', [
		[
			'bar-max',
			{
				type: 'bar',
				title: '各个地区年度销售金额对比',
				points: points(
					['东部沿海地区', '西部高原地区', '南方丘陵地区', '北方平原地区', '中部盆地地区', '东北林业地区', '西南山地地区', '西北荒漠地区'],
					['3456789.12', '-1234567.8', '2345678.91', '1987654.32', '4567891.23', '1876543.29', '2765432.18', '3654321.87'],
				),
			},
		],
		[
			'line-max',
			{
				type: 'line',
				title: '仓库库存对比',
				points: points(['一号仓库', '二号仓库', '三号仓库', '四号仓库', '五号仓库', '六号仓库', '七号仓库', '八号仓库'], ['36', '42', '39', '51', '47', '55', '44', '50']),
			},
		],
		['min', {type: 'bar', title: '对比', points: points(['甲地', '乙地'], ['36', '64'])}],
		['near', {type: 'bar', title: '区域对比', points: points(NEAR, ['1000', '990', '980'])}],
	]),
	reportCandidate(
		'comparison',
		'Comparison',
		{
			left: {
				title: '华东大区本季度，',
				points: ['销售额稳步增长超出预期，', '老客户复购率保持在高位，', '新开门店全部实现了盈利，', '回款周期比上季明显缩短，'],
			},
			right: {
				title: '华南大区本季度，',
				points: ['销售额与上一季基本持平，', '新客户数量增长较为明显，', '部分门店仍处于亏损状态，', '回款进度比上季有所放缓，'],
			},
		},
		{left: {title: '华东', points: ['增长']}, right: {title: '华南', points: ['持平']}},
	),
	reportCandidate(
		'concept-card',
		'ConceptCard',
		{
			kicker: '本季度经营重点：',
			title: '老客户带动新客户的增长。',
			points: [
				'老客户推荐带来大量的新客户线索，',
				'推荐成交的订单平均金额明显更高，',
				'门店为推荐人提供积分和专属服务，',
				'下季度将把这一做法推广到华南区。',
			],
			conclusion: '所以口碑推荐是本季度销售增长的重要来源。',
		},
		{title: '口碑', points: ['推荐']},
	),
	reportCandidate(
		'process-steps',
		'ProcessSteps',
		{
			steps: [
				{label: '收集客户的需求，', detail: '销售顾问上门了解客户的采购计划，'},
				{label: '制定报价的方案，', detail: '根据采购数量和交付周期给出报价，'},
				{label: '与客户签订合同，', detail: '法务审核条款后双方盖章确认生效，'},
				{label: '由仓库安排发货，', detail: '由物流全程跟踪直到客户签收为止，'},
				{label: '财务跟进回款项。', detail: '按合同约定的账期催收货款并对账。'},
			],
		},
		{steps: [{label: '签约'}, {label: '回款'}]},
	),
	reportCandidate(
		'timeline',
		'Timeline',
		{
			events: [
				{year: '2026年1月份', label: '华东大区启动全年的计划，', detail: '各区经理在年会上明确全年的任务，'},
				{year: '2026年2月份', label: '南京和杭州新门店开业了，', detail: '新门店开业首月的客流量超出预期，'},
				{year: '2026年4月份', label: '线上商城正式上线试运营，', detail: '线上订单由华东仓库统一负责配送，'},
				{year: '2026年6月份', label: '完成上半年度的销售目标，', detail: '上半年各项销售指标均已顺利完成，'},
				{year: '2026年7月份', label: '华南市场的开拓工作启动，', detail: '华南团队开始拜访当地的重点客户，'},
				{year: '2026年9月份', label: '三季度销售额创历史新高。', detail: '新客户贡献的销售额占比明显提升。'},
			],
		},
		{events: [{year: '7月', label: '启动'}, {year: '9月', label: '完成'}]},
	),
	calloutsCandidate(['新品陈列在入口位置，', '收银台旁摆放促销品，', '休息区延长顾客停留。'], '入口'),
	reportCandidate(
		'summary',
		'Summary',
		{
			points: [
				'三季度销售额超额完成全年的计划。',
				'华东地区回款率继续保持区域第一。',
				'新客户数量比去年同期有明显增长。',
				'下季度将重点推进华南市场的开拓。',
			],
		},
		{points: ['回顾']},
	),
	reportCandidate(
		'end-card',
		'EndCard',
		{title: '感谢各位同事在三季度的辛勤付出！', subtitle: '让我们在第四季度继续保持增长的势头再创新的佳绩。'},
		{title: '谢谢'},
	),
];

// Each preset's catalog, keyed as src/kit/presets.ts (issue #962). Catalog
// ids stay bare kinds; a report page exports them as `report:<kind>`.
export const catalogs: Record<string, Candidate[]> = {explainer: candidates, report: reportCandidates};
