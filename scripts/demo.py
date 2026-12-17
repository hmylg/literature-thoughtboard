"""Build the redistributable example from the same isolated CLI used in tests.

No existing library or user-supplied project is read. The release check creates
a second copy and compares it byte for byte. Python 3.11+, Node and debug CLI.
"""
import argparse
import copy
import hashlib
import io
import json
import re
from pathlib import Path
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / 'examples/demo_workspace.thoughtpack'
ENGLISH = ROOT / 'examples/demo_workspace_en.thoughtpack'
LOAD = ROOT / '.build/fixtures/reading-200.thoughtpack'
GRAPH = ROOT / '.build/fixtures/graph-200.thoughtpack'
FIXED = (2026, 12, 15, 0, 0, 0)
PREFIX = '00000000-0000-4000-8000-'
MAIN = PREFIX + '000000000002'
# The same starting library also exercises transfer and recovery. Give the
# public example specific questions, explanations, and visibly fictitious sources.
EXPLANATIONS = {
    '41': '先核对温度图和裂纹图是否来自同一位置。若时序无法对齐，就把这条联系保留为假设。',
    '42': '移动测点后，温差是否随测点一起移动？先用相同测点和采样间隔复测，再讨论相界的影响。',
    '43': '把温度曲线、测点分布和裂纹首次出现的时间记在同一张表里，留出一列记录缺失值。',
    '44': '按初始缺陷分组，比较局部温差相近的样本。哪些差异仍能用原有缺陷解释？',
    '45': '如果改变升温速率后两种解释仍给出相同预期，还需要哪条独立证据？在另一张画板核对反例。',
}
CITATIONS = {
    ('11', '21'): ('supports', '图 2 · 对照温度分布'),
    ('12', '21'): ('question', '图 3b · 核对测点'),
    ('12', '22'): ('supports', '图 1 · 查看相界位置'),
    ('13', '23'): ('contrast', '表 2 · 仪器时间分辨率'),
    ('14', '23'): ('contrast', '第 4 页 · 对照组条件'),
    ('15', '23'): ('question', '表 1 · 有无缺陷分组？'),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return (json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2) + '\n').encode()


def archive(data):
    data = dict(data)
    data['checksums.sha256'] = ''.join(
        f'{sha(content)}  {key}\n' for key, content in sorted(data.items())
    ).encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for name, content in sorted(data.items()):
            info = zipfile.ZipInfo(name, FIXED)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, content)
    return out.getvalue()


def example():
    # Use a new directory for each run. Normalize only timestamps and the two
    # generated identifiers. The example should open on the populated board.
    with tempfile.TemporaryDirectory(prefix='thoughtboard-demo-') as folder:
        raw = Path(folder) / 'generated.thoughtpack'
        subprocess.run(['node', 'scripts/verify-reading.mjs', '--write-fixture', str(raw)],
                       cwd=ROOT, check=True)
        with zipfile.ZipFile(raw) as z:
            original = {key: z.read(key) for key in z.namelist()}
    manifest = json.loads(original['manifest.json'])
    source = manifest['reading_anchor']
    mapping = {source['board_id']: PREFIX + '000000000003',
               source['card_id']: PREFIX + '000000000017'}
    manifest['created_at'] = '2026-12-15T00:00:00Z'
    manifest['reading_anchor'] = {'board_id': MAIN, 'card_id': None}
    if manifest['app_version'] != json.loads((ROOT / 'package.json').read_bytes())['version']:
        raise ValueError('Rebuild the CLI for the current version')
    content = {'manifest.json': canonical(manifest), 'README.txt': original['README.txt']}
    fixture = (ROOT / 'examples/fixtures/thermal-demo.png').read_bytes()
    image_name = f'assets/{sha(fixture)}.png'
    if original[image_name] != fixture:
        raise ValueError('Unexpected image')
    content[image_name] = fixture
    for key, raw in original.items():
        if not key.startswith('data/'):
            continue
        text = raw.decode()
        for old, new in mapping.items():
            text = text.replace(old, new)
        text = text.replace('这是待核的个人判断。换机后应回到此卡。', '图 3b 的实验条件是否一致？请先核对卡片下方的反证出处。')
        rows = json.loads(text)
        for row in rows:
            if key == 'data/references.json':
                row['venue'] = '虚构示例期刊'
                row['notes'] = '教学示例。作者、文献、图表编号和页码均为虚构，请勿引用。'
            if key == 'data/edges.json':
                row['detail'] = EXPLANATIONS[row['id'][-2:]]
            if key == 'data/card_references.json':
                pair = row['card_id'][-2:], row['reference_id'][-2:]
                if pair in CITATIONS:
                    row['role'], row['note'] = CITATIONS[pair]
            if key == 'data/regions.json' and row['name'] == '验证路径':
                row['description'] = '打开“比较两条解释路径”，核对它在两个重叠区域中的成员身份。'
            if key == 'data/idea_cards.json' and row['id'] == mapping.get(source['card_id']):
                # The transfer test deliberately uses a distant card. Place it
                # in view even if a reader does not restore the camera.
                row.update(x=80.0, y=110.0)
            if 'updated_at' in row:
                row['updated_at'] = '2026-12-15 00:00:00'
        content[key] = canonical(sorted(rows, key=canonical))
    return archive(content)


# Only used to build the bundled fictional example. No user content is translated.
SAMPLE_EN = {
    "虚构示意：四组相对温升，不代表实验结果": "Illustration of four relative temperature rises. Fictional data.",
    "差异吸波与裂纹": "Absorption and cracks",
    "待复核的反证": "Check the counterexample",
    "图 2 · 对照温度分布": "Fig. 2 · Compare the temperature fields",
    "图 1 · 查看相界位置": "Fig. 1 · Locate the interface",
    "图 3b · 核对测点": "Fig. 3b · Check sensor positions",
    "表 2 · 仪器时间分辨率": "Table 2 · Instrument time resolution",
    "第 4 页 · 对照组条件": "p. 4 · Control conditions",
    "表 1 · 有无缺陷分组？": "Table 1 · Were samples grouped by existing defects?",
    "第 17 页 · 图 3b · 虚构示例，不能作为论文证据": "p. 17 · Fig. 3b · Fictional example. Do not cite.",
    "先排除误差": "Rule out error",
    "移动测点后，温差是否随测点一起移动？先用相同测点和采样间隔复测，再讨论相界的影响。": "If we move the sensor, does the temperature difference move too? Repeat with the same sensor positions and sampling interval before assessing the interface.",
    "可能共同作用": "Possible interaction",
    "仍需验证": "Needs testing",
    "先核对温度图和裂纹图是否来自同一位置。若时序无法对齐，就把这条联系保留为假设。": "Check that the temperature and crack maps show the same location. If the timeline is unclear, keep this link as a hypothesis.",
    "比较结果": "Compare outcomes",
    "按初始缺陷分组，比较局部温差相近的样本。哪些差异仍能用原有缺陷解释？": "Group samples by initial defects. At similar local temperature differences, which results could those defects still explain?",
    "继续追问": "Next question",
    "如果改变升温速率后两种解释仍给出相同预期，还需要哪条独立证据？在另一张画板核对反例。": "If both explanations predict the same response to a change in heating rate, what independent evidence could distinguish them? Check the counterexample on the other board.",
    "设计对照": "Design a control",
    "把温度曲线、测点分布和裂纹首次出现的时间记在同一张表里，留出一列记录缺失值。": "Record the temperature curve, sensor positions, and time of the first crack in one table. Add a column for missing values.",
    "不同矿物的吸波能力可能不同。局部温差是否先于裂纹出现？": "Minerals may absorb microwaves at different rates. Do local temperature differences appear before cracks?",
    "先记录观察，再区分相关与因果。": "Record the observations first. Then separate correlation from causation.",
    "温度场的差异": "Temperature differences",
    "假设 A：局部温差触发应力。": "Hypothesis A. Local temperature differences cause stress.",
    "假设 B：已有缺陷主导裂纹。": "Hypothesis B. Existing defects govern cracking.",
    "需要能区分两者的证据，而不是只支持其中之一。": "Look for evidence that distinguishes these explanations.",
    "比较两条解释路径": "Compare two explanations",
    "如果加热速率降低，差异是否还存在？": "Does the difference persist at a lower heating rate?",
    "这张卡尚未关联文献，保留为待探索的问题。": "This question has no source yet. Leave it open.",
    "保留一个开放问题": "An open question",
    "对照组保持几何尺寸、含水率与测点一致。": "Match sample geometry, moisture, and sensor positions across groups.",
    "这个清单是实验设计草稿。": "This checklist is a draft.",
    "实验记录": "Lab notes",
    "测温点的位置可能影响观测。": "Sensor position may affect the result.",
    "要区分仪器响应与材料响应，并记录时间分辨率。": "Separate instrument response from material response. Record the time resolution.",
    "先排除测量误差": "Rule out measurement error",
    "热膨胀系数不同，可能使相界附近形成应力集中。": "Differences in thermal expansion may concentrate stress at an interface.",
    "待验证：需要对照实验与模型参数敏感性分析。": "Test with a control and check the model’s sensitivity to its parameters.",
    "相界会放大这种差异吗？": "Does the boundary amplify the difference?",
    "图 3b 的实验条件是否一致？请先核对卡片下方的反证出处。": "Were the conditions in Fig. 3b comparable? Check the source marked as counterevidence below.",
    "复核图 3b 的实验条件": "Check conditions in Fig. 3b",
    "研究者": "Researcher",
    "示例": "Sample",
    "教学示例。作者、文献、图表编号和页码均为虚构，请勿引用。": "Teaching sample. The authors, references, figures, and page numbers are fictional. Do not cite.",
    "非均匀加热与局部温度梯度": "Uneven heating and local temperature gradients",
    "虚构示例期刊": "Journal of Fictional Examples",
    "相界附近的应力集中": "Stress concentrations near interfaces",
    "虚构作者": "Example Author",
    "对照设计与测量误差": "Control design and measurement error",
    "观察 → 假设 → 寻找证据": "Observe → Form a hypothesis → Find evidence",
    "观察与机制": "Observations",
    "打开“比较两条解释路径”，核对它在两个重叠区域中的成员身份。": "Open “Compare two explanations” and check its membership in both overlapping regions.",
    "验证路径": "Testing the idea",
    "微波机制研究 · 虚构示例": "Microwave absorption · Sample"
}


def english_sample(sample):
    with zipfile.ZipFile(io.BytesIO(sample)) as z:
        files = {name: z.read(name) for name in z.namelist() if name != 'checksums.sha256'}
    files['README.txt'] = (
        'Select Open project file in Literature Thoughtboard to preview this sample. '
        'Choose Restore and open to create a separate copy. It includes the original '
        'embedded images and reference metadata. All examples are fictional.\n'
    ).encode()
    for key, data in files.items():
        if not key.endswith('.json'):
            continue
        text = data.decode()
        for src in sorted(SAMPLE_EN, key=len, reverse=True):
            text = text.replace(src, SAMPLE_EN[src])
        if re.search('[一-鿿]', text):
            raise ValueError(f'Missing English sample text in {key}')
        files[key] = canonical(json.loads(text))
    return archive(files)


def practice(sample, english):
    """One editable board. Reuse the reviewed chart and the exported editor schema."""
    with zipfile.ZipFile(io.BytesIO(sample)) as z:
        data = {k: z.read(k) for k in z.namelist() if k != 'checksums.sha256'}
    manifest = json.loads(data['manifest.json'])
    rows = {Path(k).stem: json.loads(v) for k, v in data.items() if k.startswith('data/')}

    def label(zh, en):
        return en if english else zh

    rows['workspaces'][0]['name'] = label('新手练习', 'Practice project')
    rows['boards'] = [dict(b, name=label('从这里开始', 'Start here'))
                      for b in rows['boards'] if b['id'] == MAIN]
    paper = rows['references'][0]
    paper['title'] = label('四组样本的温升记录（练习）', 'Temperature rise in four samples (practice)')
    rows['references'] = [paper]
    for key in ['board_reference_selection', 'workspace_reference_selection']:
        rows[key] = [r for r in rows[key] if r['reference_id'] == paper['id']
                     and r.get('board_id', MAIN) == MAIN]

    cards = sorted((c for c in rows['idea_cards'] if c['board_id'] == MAIN),
                   key=lambda c: c['id'])
    rows['idea_cards'] = cards
    root = cards[0]['content_json']['root']
    para, _, image = root['children']
    text = para['children'][0]
    caption = label('四组相对温升 · 虚构数据', 'Relative temperature rise · Fictional data')
    image.update(alt=caption, width=244)
    rows['asset_usages'][0].update(alt=caption, width=244.0)

    def rich(lines, color):
        paragraphs = []
        for line in lines:
            pieces = [dict(text, text=part, format=i % 2,
                           style=f'color: {color};' if i % 2 else '')
                      for i, part in enumerate(line.split('*')) if part]
            paragraphs.append(dict(para, children=pieces))
        return {'root': dict(root, children=paragraphs)}

    lessons = [
        ('移动这张卡', '按住右上角的*六个点*，把我拖到一旁。',
         '选中我，拖动*角上的小方块*改变大小。'),
        ('写下你的问题', '点一下正文，补完这句话。',
         '我最想弄清的是……', '想再写一条？点顶部的*＋ 思想卡*，或双击画板空白处。'),
        ('试着删掉我', '点我右上角的*…*，选择*删除思想卡*，再点*确认删除*。',
         '再点顶部的*↶ 撤销*。看看我和连线能不能一起回来。'),
        ('哪组温升最高？', '点底部的*文献*，看看图出自哪一页。'),
        ('从观察到问题', '*观察*　第四组的柱子最高。',
         '*追问*　第四组最后的温度也最高吗？',
         '点左边的*为什么*，读一读理由。再点顶部的*连线*，从这张卡边缘的连接点拖到 06。'),
        ('一起移动三张卡', '按住这排上方的*区域标题*，拖动一下。三张卡会一起走。',
         '想改动这组卡？点区域标题，再点旁边的*… → 编辑区域 → 成员*。',
         '点左侧文献上的*＋ 记一条*，新卡会自动带上出处。'),
    ] if not english else [
        ('Move this card', 'Drag the *six dots* in the top right of this card, then let go.',
         'Click the card and drag a *corner handle* to resize it.'),
        ('Ask a question', 'Finish this sentence.',
         'I want to find out…', 'Click *＋ Card* or double-click a blank spot to add a card.'),
        ('Delete me', 'Open *…* in the top right of this card. Choose *Delete card*, then *Delete*.',
         'Click *↶ Undo* at the top. Does the link come back with me?'),
        ('Which bar is tallest?', 'Click the *citation* to find the page.'),
        ('Look closer', '*Observation*   The fourth bar is tallest.',
         '*Question*   Was the fourth sample also the hottest at the end?',
         'Click *Why?* to read the reasoning. Then click *Link* and drag a dot on the edge of this card to card 06.'),
        ('Move cards together', 'Drag the *region title* above this row to move all three cards.',
         'To change the group, click the title, then *… → Edit region → Members*.',
         'Click *＋ Add note* on a reference to create a card that cites it.'),
    ]
    for i, (card, (title, *lines)) in enumerate(zip(cards, lessons, strict=True)):
        color = '#197164' if i < 3 else '#995d25'
        number = f'{i+1:02d}'
        content = rich(lines, color)
        if i == 3:
            content['root']['children'].append(image)
            lines.append('')
        card.update(title=f'{number}  {title}', title_font_size=17.0,
                    title_content_json=rich([f'*{number}*  {title}'], color),
                    content_json=content, plain_text='\n'.join(lines).replace('*', ''),
                    x=44 + (i % 3) * 394, y=68 if i < 3 else 384,
                    width=314, height=226 if i < 3 else 310)
    rows['asset_usages'][0]['card_id'] = cards[3]['id']
    rows['card_references'] = [dict(
        rows['card_references'][0], card_id=cards[3]['id'], reference_id=paper['id'],
        role='supports', note=label('第 2 页 · 图 1 · 第四组温升最高（虚构数据）',
                                    'p. 2 · Fig. 1 · Sample 4 rose the most (fictional data).'))]

    first, second = rows['regions']
    first.update(path='M20 16H1170V314H20Z', name=label('先试这三步', 'Try these three steps'),
                 description=label('按住画板空白处拖动，平移视野。双击空白处可以新建思想卡。',
                                   'Drag an empty spot to pan. Double-click to add a card.'))
    second.update(path='M20 332H1170V714H20Z',
                  name=label('从一张图开始提问', 'From chart to question'),
                  description=label('这张图和文献都是虚构的。试试在区域中整理证据，连起观察和问题。',
                                    'The chart and reference are fictional. Group the evidence and link it to a question.'))
    rows['region_memberships'] = [
        dict(board_id=MAIN, card_id=c['id'], region_id=rows['regions'][i // 3]['id'],
             source='manual_include') for i, c in enumerate(cards)]
    links = [
        (0, label('写一写', 'Write'), label('在下一张卡上写一句话。', 'Write a sentence on the next card.')),
        (1, label('试一试', 'Try it'), label('试着删除第三张卡，再撤销。', 'Delete the third card, then undo.')),
        (3, label('为什么', 'Why?'),
         label('柱高只说明温升的大小。比较最终温度，还需要知道每组的起始温度。',
               'The bars show changes in temperature. To compare final temperatures, we also need the starting values.')),
    ]
    rows['edges'] = [
        dict(edge, source_id=cards[i]['id'], target_id=cards[i+1]['id'],
             source_side='right', target_side='left', source_arrow=0, directed=1,
             label_visible=int(i == 3), bullets_json=[heading], detail=detail)
        for edge, (i, heading, detail) in zip(rows['edges'], links)]
    for table, values in rows.items():
        data[f'data/{table}.json'] = canonical(values)
        manifest['object_counts']['cards' if table == 'idea_cards' else table] = len(values)
    data['manifest.json'] = canonical(manifest)
    return archive(data)


def load_fixture(graph=False):
    # Temporary performance input, never included in the distributable source.
    with zipfile.ZipFile(EXAMPLE) as z:
        data = {k: z.read(k) for k in z.namelist() if k != 'checksums.sha256'}
    manifest = json.loads(data['manifest.json'])
    cards = json.loads(data['data/idea_cards.json'])
    card = next(c for c in cards if c['id'].endswith('0011'))
    image = json.loads(data['data/asset_usages.json'])[0]
    links = json.loads(data['data/card_references.json'])
    ref = next(link for link in links if link['card_id'] == card['id'])
    boards = json.loads(data['data/boards.json'])
    rows = {'boards': [b for b in boards if b['id'] == MAIN], 'regions': [],
            'region_memberships': [], 'edges': [], 'idea_cards': [],
            'asset_usages': [], 'card_references': []}
    for i in range(200):
        item = copy.deepcopy(card)
        item.update(id=PREFIX + f'{i+1000:012d}', title=f'虚构图文笔记 {i+1}',
                    x=36 + 350 * (i % 16), y=36 + 390 * (i // 16))
        rows['idea_cards'].append(item)
        rows['asset_usages'].append(dict(image, card_id=item['id']))
        rows['card_references'].append(dict(ref, card_id=item['id']))
    if graph:
        # One board with non-trivial geometry in addition to all 200 image
        # cards. This is the original scale benchmark, separate from the
        # many-project snapshot and reading workloads.
        paper = json.loads(data['data/references.json'])[0]
        edge = json.loads(data['data/edges.json'])[0]
        region = json.loads(data['data/regions.json'])[0]
        papers = [dict(paper, id=PREFIX + f'{i+2000:012d}', title=f'虚构对照研究 {i+1}')
                  for i in range(100)]
        rows['references'] = papers
        rows['workspace_reference_selection'] = [
            dict(reference_id=p['id'], workspace_id=boards[0]['workspace_id']) for p in papers]
        rows['board_reference_selection'] = [
            dict(reference_id=p['id'], board_id=MAIN) for p in papers]
        for i, link in enumerate(rows['card_references']):
            link['reference_id'] = papers[i // 2]['id']
        for i in range(100):
            pair = rows['idea_cards'][2*i:2*i+2]
            rows['edges'].append(dict(edge, id=PREFIX + f'{i+3000:012d}',
                                      source_id=pair[0]['id'], target_id=pair[1]['id']))
        for i in range(30):
            x, y = 10 + 700 * (i % 8), 4 + 780 * (i // 8)
            item = dict(region, id=PREFIX + f'{i+4000:012d}', name=f'虚构对照组 {i+1}',
                        path=f'M{x} {y}H{x+690}V{y+778}H{x}Z')
            rows['regions'].append(item)
            for j in (0, 1, 16, 17):
                c = rows['idea_cards'][32 * (i // 8) + 2 * (i % 8) + j]
                rows['region_memberships'].append(dict(board_id=MAIN, region_id=item['id'],
                                                       card_id=c['id'], source='manual_include'))
    for table, values in rows.items():
        data[f'data/{table}.json'] = canonical(values)
        manifest['object_counts']['cards' if table == 'idea_cards' else table] = len(values)
    data['manifest.json'] = canonical(manifest)
    return archive(data)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--write', action='store_true', help='regenerate the versioned example')
    mode.add_argument('--load', action='store_true', help='generate the isolated 200-card test pack')
    mode.add_argument('--graph', action='store_true', help='200 cards, 100 references and edges, 30 regions')
    args = parser.parse_args()
    target = GRAPH if args.graph else LOAD if args.load else EXAMPLE
    value = load_fixture(args.graph) if args.load or args.graph else example()
    samples = [(target, value)]
    if target == EXAMPLE:
        english = english_sample(value)
        samples += [(ENGLISH, english),
                    (EXAMPLE.with_name('quick_start.thoughtpack'), practice(value, False)),
                    (EXAMPLE.with_name('quick_start_en.thoughtpack'), practice(english, True))]
    for target, value in samples:
        if target.is_symlink() or target.resolve() != target:
            raise SystemExit('Refusing a linked output path')
        if args.write or args.load or args.graph:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(value)
        elif target.read_bytes() != value:
            raise SystemExit('The published demo differs from a clean, synthetic build')
        print(target.name, sha(value))
