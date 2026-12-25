'use strict';
// The memory dialog (index.html #memoryDialog): the user memory and one project's project and
// private memory, from /api/memory (web/memory_api.py), with the stale and conflict flags and
// the global mark; edit an entry in #memoryEntryDialog (a user entry can be made global), mark it
// still valid, or delete it after a confirmation.
// app.js opens it through window.MemoryDialog.open(project); it uses only these helpers of
// app.js, at call time: $, el, button, call, toast, confirmDialog, openDialog, options.
(() => {
  const SCOPES = [['', 'Every scope'], ['user', 'User'], ['project', 'Project'], ['learned', 'Learned from you'],
    ['private', 'Private']];
  const TYPES = [['', 'Every type'], ['preference', 'Preference'], ['feedback', 'Feedback'],
    ['decision', 'Decision'], ['fact', 'Fact'], ['convention', 'Convention'], ['gotcha', 'Gotcha'],
    ['map', 'Code map']];
  const FLAGS = {
    stale: ['stale', 'Not validated for 90 days: is it still true?'],
    conflict: ['conflict', 'Another entry has the same title and says something else'],
  };
  let project = null, ticket = 0, searchTimer = null;

  const dialog = () => $('memoryDialog');
  const field = name => dialog().querySelector(`[data-filter="${name}"]`);

  function open(name) {
    project = name || null;
    const box = dialog();
    box.querySelector('[data-project]').textContent = project || 'user';
    options(field('scope'), project ? SCOPES : SCOPES.slice(0, 2), '');
    options(field('type'), TYPES, '');
    field('q').value = ''; field('all').checked = false;
    box.querySelector('[data-list]').replaceChildren();
    if (!box.open) box.showModal();
    render();
  }

  async function render() {
    const box = dialog();
    if (!box.open) return;
    const mine = ++ticket, query = new URLSearchParams();
    if (project) query.set('project', project);
    for (const name of ['scope', 'type', 'q']) if (field(name).value.trim()) query.set(name, field(name).value.trim());
    if (field('all').checked) query.set('all', '1');
    let entries;
    try { entries = (await call(`/api/memory?${query}`)).entries; }
    catch (error) { if (mine === ticket) toast(error.message, true); return; }
    if (mine !== ticket || !box.open) return;  // a newer pass runs
    const list = box.querySelector('[data-list]');
    list.replaceChildren(...entries.map(entryNode));
    if (!entries.length) list.append(el('div', 'empty-note', 'No memory entries.'));
    const flagged = entries.filter(entry => entry.flags.length).length;
    box.querySelector('[data-count]').textContent =
      `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${flagged ? ` · ${flagged} flagged` : ''}`;
  }

  function entryNode(entry) {
    const node = el('div', `list-item memory-item${entry.active ? '' : ' inactive'}`);
    const head = el('div', 'item-head'), tools = el('div', 'item-tools');
    const named = { project, scope: entry.scope, id: entry.id };
    tools.append(
      button('ghost icon', 'restore', '', () => change('/api/memory/validate', named, 'Marked as still valid'), 'Still valid'),
      button('ghost icon', 'pencil', '', () => edit(entry), 'Edit'),
      button('ghost icon', 'trash', '', () => remove(entry), 'Delete'));
    head.append(el('span', 'chip', entry.scope), el('span', 'title', entry.title));
    if (entry.global) {
      const chip = el('span', 'chip', 'global');
      chip.title = 'Wins over the project’s and the private entries on the same subject';
      head.append(chip);
    }
    for (const flag of entry.flags) {
      const [label, help] = FLAGS[flag] || [flag, ''];
      const chip = el('span', `chip flag flag-${flag}`, label);
      chip.title = help;
      head.append(chip);
    }
    if (!entry.active) head.append(el('span', 'chip', entry.status === 'active' ? 'expired' : entry.status));
    head.append(tools);
    const meta = [entry.type, entry.id, `validated ${entry.last_validated}`];
    if (entry.expires) meta.push(`until ${entry.expires}`);
    if (entry.paths) meta.push(entry.paths);
    const source = el('p', 'source', `“${entry.source}” · ${entry.origin}`);
    node.append(head, el('p', 'description', entry.body), el('div', 'meta mono', meta.join(' · ')), source);
    return node;
  }

  async function change(path, body, done) {
    try { await call(path, body); toast(done); } catch (error) { toast(error.message, true); }
    await render();
  }

  function edit(entry) {
    const box = $('memoryEntryDialog'), form = box.querySelector('form');
    box.querySelector('[data-title]').textContent = `Edit ${entry.scope} memory · ${entry.id}`;
    options(form.elements.type, TYPES.slice(1), entry.type);
    form.elements.title.value = entry.title;
    form.elements.body.value = entry.body;
    form.elements.paths.value = entry.paths || '';
    form.elements.expires.value = entry.expires || '';
    form.querySelector('[data-global]').hidden = entry.scope !== 'user';
    form.elements.global.checked = entry.global;
    openDialog(box, async data => {
      const changes = {};
      for (const key of ['title', 'body', 'type', 'paths', 'expires']) {
        const value = data.get(key), old = entry[key] || '';
        if (value !== old) changes[key] = value;
      }
      const global = data.get('global') === 'on';
      if (entry.scope === 'user' && global !== entry.global) changes.global = global;
      if (Object.keys(changes).length) {
        await call('/api/memory/edit', { project, scope: entry.scope, id: entry.id, changes });
        toast('Memory entry saved');
      }
      await render();
    });
  }

  function remove(entry) {
    confirmDialog({
      title: `Delete “${entry.title}”?`,
      text: `It leaves ${entry.scope} memory for good, and agents no longer get it. To change it, edit it instead.`,
      ok: 'Delete',
      action: async () => {
        await call('/api/memory/delete', { project, scope: entry.scope, id: entry.id });
        toast('Memory entry deleted'); await render();
      },
    });
  }

  function setup() {
    const box = dialog();
    box.querySelector('[data-close]').onclick = () => box.close();
    for (const name of ['scope', 'type', 'all']) field(name).onchange = render;
    field('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(render, 250); };
  }

  window.MemoryDialog = { open, setup };
})();
