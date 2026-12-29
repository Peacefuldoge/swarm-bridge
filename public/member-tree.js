// Loaded inside the workstation's existing closure. Reuse its selection,
// replay, escaping and keyboard handlers, but keep native workers under their lead.
function updateMemberCount(children) {
  const count = children.filter((k) => elements[k].native).length;
  if (count) $('count').textContent = (children.length + 1 - count) + ' 个任务节点 · ' + count + ' 名原生成员';
}

function memberBadge(key) {
  const value = snap.status[key];
  if (value === 'blocked') {
    const latest = snap.events.findLast((e) => e.who === key);
    if (latest?.text.includes('等待确认蜂群交付')) return '<span class="state blocked">待确认</span>';
  }
  if (!elements[key]?.native) return stateBadge(value);
  const label = { running: '已加入', stop: elements[key].detached ? '结束跟踪' : '已关闭' }[value];
  return label ? '<span class="state ' + value + '">' + label + '</span>' : stateBadge(value);
}

function drawMemberTree(graph, keys, links) {
  const members = keys.filter((key) => elements[key].native);
  const open = members.filter((key) => snap.status[key] === 'running').length;
  const grouped = new Map();
  for (const key of keys) {
    const parent = elements[key].parent;
    if (!grouped.has(parent)) grouped.set(parent, []);
    grouped.get(parent).push(key);
  }
  function branch(key) {
    const children = grouped.get(key) || [];
    const nested = children.length
      ? '<div class="sw-children">' + children.map(branch).join('') + '</div>'
      : '';
    return '<div class="sw-branch' + (elements[key].native ? ' sw-member' : '') + '">' +
      nodeMarkup(key) + nested + '</div>';
  }
  const transfers = links.filter((pair) => pair.n);
  graph.style.height = 'auto';
  graph.innerHTML = '<div class="sw-tree">' + branch(ROOT) + '</div>' +
    '<div class="grid-links">' + transfers.map((pair) => linkButton(pair, '', true)).join('') + '</div>';
  $('peerCount').textContent = members.length + ' 名原生成员 · ' + open + ' 名跟踪中';
}
