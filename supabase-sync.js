/* ============================================================================
 * VertX Board — sincronização multiusuário com Supabase Realtime
 * ----------------------------------------------------------------------------
 * Liga o quadro (exportado do Miro Local) a um projeto Supabase NOVO:
 *   - Persistência: quadros em `boards`, elementos em `board_elements`.
 *   - Tempo real: postgres_changes (INSERT/UPDATE/DELETE) + presence.
 *   - Conflito: last-write-wins POR ELEMENTO (comparando `updated_at`).
 *   - Presença: nome digitado no primeiro acesso + cursor colorido com nome.
 *   - Sem Supabase configurado: o app continua usável em modo local
 *     (salva no localStorage do navegador) — nada quebra.
 *
 * Integração com o app: o script é carregado DEPOIS do script principal e
 * apenas "embrulha" funções globais que já existem (commitChange,
 * switchBoard, createBoard, deleteBoard, restore) para agendar o salvamento.
 * Nenhuma função do quadro foi reescrita.
 * ========================================================================== */
(function () {
  'use strict';

  /* ---------------- constantes ---------------- */
  var LS_BOARDS = 'vertxboard.boards.v1';
  var LS_NAME = 'vertxboard.name';
  var LS_CLIENT = 'vertxboard.clientId';
  var SAVE_DEBOUNCE_MS = 600;
  var CURSOR_THROTTLE_MS = 60;
  var COLORS = ['#6a0dad', '#ea59dc', '#8b2fd6', '#f59f00', '#2f9e44', '#e03131', '#1098ad', '#ff6b6b'];

  /* ---------------- utilidades ---------------- */
  function $(id) { return document.getElementById(id); }
  function uid() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function nowIso() { return new Date().toISOString(); }
  function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; } }
  function hashStr(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* armazenamento indisponível */ } }
  function toast(msg) { try { if (typeof window.toast === 'function') window.toast(msg); } catch (e) { /* sem toast */ } }

  /* ---------------- identidade deste navegador ---------------- */
  var clientId = lsGet(LS_CLIENT);
  if (!clientId) { clientId = uid(); lsSet(LS_CLIENT, clientId); }
  var myColor = COLORS[hashStr(clientId) % COLORS.length];
  var myName = lsGet(LS_NAME) || '';

  /* ---------------- configuração ---------------- */
  var cfg = window.VERTX_BOARD_CONFIG || {};
  var SUPABASE_URL = cfg.SUPABASE_URL || '';
  var SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY || '';
  var configured = !!SUPABASE_URL && !!SUPABASE_ANON_KEY &&
    SUPABASE_URL.indexOf('SEU-PROJETO') === -1 &&
    SUPABASE_ANON_KEY.indexOf('SUA-ANON-KEY') === -1 &&
    SUPABASE_URL.indexOf('http') === 0;

  /* ---------------- estado interno ---------------- */
  var mode = 'local';               // 'local' | 'cloud'
  var sb = null;                    // cliente Supabase
  var dbChannel = null;             // postgres_changes
  var presenceChannel = null;       // presence + broadcast de cursor
  var saveTimer = null;
  var applyingRemote = false;
  var knownElTs = {};               // elementId -> updated_at (último conhecido)
  var initialLoadPending = false;   // true do startCloud até o loadFromCloud terminar
  var loadDone = false;             // true quando a carga inicial terminou (ou falhou)
  var preLoadIds = {};              // ids dos quadros que já existiam quando a carga começou
  var touchedAfterLoad = {};        // ids dos quadros criados/editados nesta sessão após a carga começar
  function markTouched(id) { if (id) touchedAfterLoad[id] = true; }
  var lastSyncedEls = {};           // boardId -> { elementId -> JSON do dado salvo }
  var remoteCursors = {};           // clientId -> { el, name, color }
  var lastCursorSent = 0;
  var started = false;

  /* ---------------- pílula de status ---------------- */
  var statusEl = null;
  var hideTimer = null;
  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.background = kind === 'cloud' ? '#2f9e44'
      : kind === 'saving' ? '#f59f00'
      : kind === 'error' ? '#e03131' : '#495057';
    // A pílula aparece só enquanto sincroniza e por alguns segundos depois;
    // depois some sozinha para o quadro ficar limpo. Erro fica visível.
    statusEl.style.display = 'block';
    statusEl.style.opacity = '1';
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    if (kind === 'cloud' || kind === 'local') {
      var ms = kind === 'cloud' ? 4000 : 6000;
      hideTimer = setTimeout(function () {
        if (!statusEl) return;
        statusEl.style.opacity = '0';
        setTimeout(function () { if (statusEl) statusEl.style.display = 'none'; }, 450);
      }, ms);
    }
  }
  function buildStatusPill() {
    if ($('vertxSyncStatus')) return;
    var el = document.createElement('div');
    el.id = 'vertxSyncStatus';
    el.title = 'Clique para trocar o nome que aparece para o outro';
    el.style.cssText = 'position:fixed;left:12px;bottom:66px;z-index:9999;' +
      'background:#495057;color:#fff;font:12px/1.4 system-ui,sans-serif;' +
      'padding:6px 10px;border-radius:999px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.25);' +
      'max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:opacity .4s;';
    el.textContent = 'VertX Board — iniciando…';
    el.addEventListener('click', function () { askName(true); });
    document.body.appendChild(el);
    statusEl = el;
  }

  /* ---------------- nome de exibição ---------------- */
  function askName(force) {
    if (myName && !force) return;
    if ($('vertxNameOverlay')) return;
    var ov = document.createElement('div');
    ov.id = 'vertxNameOverlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(9,9,9,.55);';
    ov.innerHTML =
      '<div style="background:#fff;color:#090909;border-radius:16px;padding:24px;width:min(92vw,360px);' +
      'box-shadow:0 12px 40px rgba(0,0,0,.35);font-family:system-ui,sans-serif;">' +
      '<img src="./assets/logo-vx-simbolo.png" alt="VX Mídia" style="height:44px;width:auto;display:block;margin-bottom:12px;" />' +
      '<div style="font-size:18px;font-weight:700;margin-bottom:4px;">Quem está mexendo no quadro?</div>' +
      '<div style="font-size:13px;color:#666;margin-bottom:14px;">Seu nome aparece junto do seu cursor para a outra pessoa ver ao vivo.</div>' +
      '<input id="vertxNameInput" placeholder="Ex.: Caio" maxlength="24" value="" ' +
      'style="width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ddd;border-radius:10px;font-size:15px;outline:none;" />' +
      '<button id="vertxNameOk" style="width:100%;margin-top:12px;padding:11px;border:0;border-radius:999px;cursor:pointer;' +
      'background:linear-gradient(90deg,#6a0dad,#ea59dc);color:#fff;font-size:15px;font-weight:700;">Entrar no quadro</button>' +
      '</div>';
    document.body.appendChild(ov);
    var input = $('vertxNameInput');
    input.value = myName || '';
    function save() {
      var v = (input.value || '').trim();
      if (!v) { input.focus(); input.style.borderColor = '#e03131'; return; }
      myName = v;
      lsSet(LS_NAME, v);
      ov.remove();
      if (presenceChannel) { try { presenceChannel.track({ name: myName, color: myColor, clientId: clientId }); } catch (e) { /* sem presence */ } }
      notifyPresence();
    }
    $('vertxNameOk').addEventListener('click', save);
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') save(); });
    setTimeout(function () { input.focus(); }, 50);
  }

  /* ---------------- acesso ao estado do app ---------------- */
  function appBoards() { return (typeof window.boards !== 'undefined') ? window.boards : []; }
  function appActiveId() { return (typeof window.activeBoardId !== 'undefined') ? window.activeBoardId : null; }
  function appCurrentBoard() {
    if (typeof window.currentBoard === 'function') { try { return window.currentBoard(); } catch (e) { return null; } }
    var list = appBoards(), id = appActiveId();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function capture() { try { if (typeof window.captureBoard === 'function') window.captureBoard(); } catch (e) { /* sem capture */ } }
  function render() { try { if (typeof window.renderAll === 'function') window.renderAll(); } catch (e) { /* sem render */ } }

  /* ---------------- espelho local (backup + modo local) ---------------- */
  function mirrorLocal() {
    try {
      var list = appBoards();
      lsSet(LS_BOARDS, JSON.stringify({ boards: list, activeBoardId: appActiveId(), savedAt: nowIso() }));
    } catch (e) { /* localStorage cheio ou indisponível */ }
  }
  function restoreLocal() {
    var raw = lsGet(LS_BOARDS);
    if (!raw) return false;
    var data;
    try { data = JSON.parse(raw); } catch (e) { return false; }
    if (!data || !data.boards || !data.boards.length) return false;
    try {
      var list = appBoards();
      list.length = 0;
      data.boards.forEach(function (b) { list.push(b); });
      if (typeof window !== 'undefined') {
        window.activeBoardId = data.activeBoardId || list[0].id;
        if (window.state) window.state.objects = appCurrentBoard() ? appCurrentBoard().objects : [];
      }
      render();
      return true;
    } catch (e) { return false; }
  }

  /* ---------------- salvamento (debounce) ---------------- */
  function scheduleSave() {
    if (applyingRemote) return;
    if (saveTimer) clearTimeout(saveTimer);
    setStatus('Salvando…', 'saving');
    saveTimer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
  }

  function boardToRow(b) {
    return {
      id: b.id, name: b.name || 'Quadro sem nome', space: b.space || 'Projetos',
      scale: b.scale || 1, pan_x: b.panX || 0, pan_y: b.panY || 0,
      note: b.note || '', versions: b.versions || [],
      updated_at: nowIso(), updated_by: clientId
    };
  }

  function saveNow() {
    saveTimer = null;
    if (applyingRemote) return;
    capture();
    mirrorLocal();
    if (mode !== 'cloud' || !sb) { setStatus('Modo local — sem Supabase', 'local'); return; }

    var ts = nowIso();
    var list = appBoards();
    // Enquanto a carga inicial não terminou, não sobe os quadros que já
    // existiam antes dela (ex.: os iniciais criados pelo app) — só os que
    // foram criados/editados nesta sessão. Sem isso, cada abertura do app
    // duplicaria os quadros iniciais na nuvem antes da carga terminar.
    var rowsToSave = initialLoadPending
      ? list.filter(function (bb) { return !preLoadIds[bb.id] || touchedAfterLoad[bb.id]; })
      : list;
    if (!rowsToSave.length) return;
    var boardRows = rowsToSave.map(boardToRow);
    var b = appCurrentBoard();
    var elRows = [];
    var currentIds = {};
    if (b && b.objects && rowsToSave.some(function (bb) { return bb.id === b.id; })) {
      b.objects.forEach(function (o, i) {
        if (!o || !o.id) return;
        currentIds[o.id] = true;
        elRows.push({ board_id: b.id, element_id: o.id, data: clone(o), ord: i, updated_at: ts, updated_by: clientId });
      });
    }
    // Elementos removidos desde o último salvamento -> DELETE (last-write-wins)
    // Só quando o quadro ativo está sendo salvo: se ele ficou fora deste
    // saveNow (carga inicial pendente), não apagar nada dele na nuvem.
    var savingActive = !!(b && rowsToSave.some(function (bb) { return bb.id === b.id; }));
    var prev = savingActive ? (lastSyncedEls[b.id] || {}) : {};
    var removed = savingActive ? Object.keys(prev).filter(function (id) { return !currentIds[id]; }) : [];

    setStatus('Sincronizando…', 'saving');
    var pending = [];
    pending.push(sb.from('boards').upsert(boardRows, { onConflict: 'id' }));
    if (b) {
      if (elRows.length) pending.push(sb.from('board_elements').upsert(elRows, { onConflict: 'board_id,element_id' }));
    // Exclusão em lotes de 50: o banco barra DELETEs de mais de 100 linhas
    // numa tacada só (proteção contra destruição em massa).
    if (removed.length) {
      for (var ci = 0; ci < removed.length; ci += 50) {
        pending.push(sb.from('board_elements').delete().eq('board_id', b.id).in('element_id', removed.slice(ci, ci + 50)));
      }
    }
    }
    Promise.all(pending).then(function (results) {
      var err = null;
      results.forEach(function (r) { if (r && r.error) err = r.error; });
      if (err) { setStatus('Erro ao sincronizar — salvo local', 'error'); return; }
      if (b && savingActive) {
        lastSyncedEls[b.id] = {};
        elRows.forEach(function (r) { lastSyncedEls[b.id][r.element_id] = JSON.stringify(r.data); knownElTs[r.element_id] = ts; });
        removed.forEach(function (id) { delete knownElTs[id]; });
      }
      setStatus('Sincronizado ✓ ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 'cloud');
    }).catch(function () {
      setStatus('Offline — salvo local', 'error');
    });
  }

  /* ---------------- carga inicial da nuvem ---------------- */
  function boardFromRow(row, elements) {
    return {
      id: row.id, name: row.name, space: row.space || 'Projetos',
      scale: Number(row.scale) || 1, panX: Number(row.pan_x) || 0, panY: Number(row.pan_y) || 0,
      note: row.note || '', versions: row.versions || [],
      objects: elements.map(function (e) { return e.data; })
    };
  }

  function loadFromCloud() {
    initialLoadPending = true;
    loadDone = false;
    preLoadIds = {};
    touchedAfterLoad = {};
    appBoards().forEach(function (bb) { preLoadIds[bb.id] = true; });
    setStatus('Carregando quadros da nuvem…', 'saving');
    // Quadros arquivados (exclusão suave) não voltam para a lista.
    // Se a migração 002-security.sql ainda não rodou no projeto, a coluna
    // archived_at não existe — aí carrega sem o filtro (equivale, pois
    // nenhum quadro pode estar arquivado sem a coluna).
    function fetchBoards(withArchivedFilter) {
      var q = sb.from('boards').select('*');
      if (withArchivedFilter) q = q.is('archived_at', null);
      return q.order('updated_at', { ascending: true });
    }
    return fetchBoards(true)
      .then(function (res) {
        if (res.error && /archived_at/i.test(res.error.message || '')) return fetchBoards(false);
        if (res.error) throw res.error;
        return sb.from('board_elements').select('*').order('ord', { ascending: true })
          .then(function (res2) {
            if (res2.error) throw res2.error;
            return { boards: res.data || [], elements: res2.data || [] };
          });
      })
      .then(function (data) {
        if (!data.boards.length) {
          // Nuvem vazia: primeira vez — sobe os quadros que já existem aqui.
          initialLoadPending = false;
          loadDone = true;
          return saveNow() || null;
        }
        var byBoard = {};
        data.elements.forEach(function (e) {
          (byBoard[e.board_id] = byBoard[e.board_id] || []).push(e);
          knownElTs[e.element_id] = e.updated_at;
        });
        var fresh = data.boards.map(function (row) { return boardFromRow(row, byBoard[row.id] || []); });
        applyingRemote = true;
        try {
          var list = appBoards();
          var keepActive = appActiveId();
          // Mescla em vez de substituir: a consulta da carga inicial pode
          // ter sido executada no servidor ANTES de uma edição local chegar
          // à nuvem, então o retrato pode estar desatualizado. Edições
          // locais feitas durante a carga vencem; quadros iniciais
          // duplicados (não tocados e fora da nuvem) são descartados.
          var freshById = {};
          fresh.forEach(function (bb) { freshById[bb.id] = bb; });
          var merged = [];
          list.forEach(function (bb) {
            if (freshById[bb.id]) {
              merged.push(touchedAfterLoad[bb.id] ? bb : freshById[bb.id]);
              delete freshById[bb.id];
            } else if (touchedAfterLoad[bb.id]) {
              merged.push(bb); // criado/editado aqui durante a carga
            }
            // senão: quadro local pré-carga sem correspondente na nuvem
            // (ex.: inicial duplicado) -> descartado.
          });
          fresh.forEach(function (bb) { if (freshById[bb.id]) merged.push(bb); });
          list.length = 0;
          merged.forEach(function (bb) { list.push(bb); });
          var stillThere = merged.some(function (bb) { return bb.id === keepActive; });
          window.activeBoardId = stillThere ? keepActive : (merged[0] && merged[0].id);
          if (window.state) window.state.objects = appCurrentBoard() ? appCurrentBoard().objects : [];
          var nameEl = $('boardName');
          if (nameEl && appCurrentBoard()) nameEl.value = appCurrentBoard().name;
          merged.forEach(function (bb) {
            lastSyncedEls[bb.id] = {};
            bb.objects.forEach(function (o) { if (o && o.id) lastSyncedEls[bb.id][o.id] = JSON.stringify(o); });
          });
          mirrorLocal();
        } finally { applyingRemote = false; }
        initialLoadPending = false;
        loadDone = true;
        render();
        setStatus('Sincronizado ✓', 'cloud');
      })
      .catch(function (err) {
        initialLoadPending = false;
        loadDone = true;
        setStatus('Nuvem indisponível — modo local', 'error');
        if (window.console && console.warn) console.warn('[VertX Board] falha ao carregar da nuvem:', err);
      });
  }

  /* ---------------- aplicação de mudanças remotas ---------------- */
  function applyRemoteElement(ev) {
    var row = ev.new || ev.old;
    if (!row || row.updated_by === clientId) return;
    var boardId = row.board_id, elId = row.element_id;
    var list = appBoards();
    var b = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === boardId) { b = list[i]; break; }
    if (!b) return;
    var isDelete = ev.eventType === 'DELETE';
    var remoteTs = row.updated_at || '';
    // Last-write-wins por elemento: ignora mudança mais antiga que a nossa.
    if (knownElTs[elId] && remoteTs && remoteTs <= knownElTs[elId] && !isDelete) return;
    if (isDelete && knownElTs[elId] && row.updated_at && row.updated_at < knownElTs[elId]) return;

    applyingRemote = true;
    try {
      b.objects = b.objects || [];
      var idx = -1;
      for (var j = 0; j < b.objects.length; j++) if (b.objects[j] && b.objects[j].id === elId) { idx = j; break; }
      if (isDelete) {
        if (idx >= 0) b.objects.splice(idx, 1);
        delete knownElTs[elId];
        if (lastSyncedEls[boardId]) delete lastSyncedEls[boardId][elId];
      } else {
        var data = clone(row.data);
        if (idx >= 0) b.objects[idx] = data;
        else {
          var at = (typeof row.ord === 'number') ? Math.min(row.ord, b.objects.length) : b.objects.length;
          b.objects.splice(at, 0, data);
        }
        knownElTs[elId] = remoteTs || nowIso();
        if (!lastSyncedEls[boardId]) lastSyncedEls[boardId] = {};
        lastSyncedEls[boardId][elId] = JSON.stringify(data);
      }
      if (b.id === appActiveId()) {
        if (window.state) window.state.objects = b.objects;
        if (window.state && window.state.selected) window.state.selected.clear();
        render();
      }
    } finally { applyingRemote = false; }
    mirrorLocal();
  }

  function applyRemoteBoard(ev) {
    var row = ev.new || ev.old;
    if (!row || row.updated_by === clientId) return;
    var list = appBoards();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === row.id) { idx = i; break; }
    applyingRemote = true;
    try {
      if (ev.eventType === 'DELETE') {
        if (idx >= 0) {
          var wasActive = list[idx].id === appActiveId();
          list.splice(idx, 1);
          if (wasActive && list.length) {
            window.activeBoardId = list[0].id;
            if (window.state) window.state.objects = list[0].objects || [];
          }
          toast('Um quadro foi apagado pela outra pessoa');
        }
      } else if (ev.eventType === 'INSERT') {
        if (idx < 0) {
          list.push({ id: row.id, name: row.name, space: row.space || 'Projetos',
            scale: Number(row.scale) || 1, panX: Number(row.pan_x) || 0, panY: Number(row.pan_y) || 0,
            note: row.note || '', versions: row.versions || [], objects: [] });
          toast('Novo quadro: ' + (row.name || 'sem nome'));
        }
      } else {
        // Exclusão suave remota: a outra pessoa arquivou o quadro.
        if (row.archived_at && idx >= 0) {
          var wasActiveA = list[idx].id === appActiveId();
          list.splice(idx, 1);
          if (wasActiveA && list.length) {
            window.activeBoardId = list[0].id;
            if (window.state) window.state.objects = list[0].objects || [];
          }
          toast('Um quadro foi arquivado pela outra pessoa');
        } else if (idx >= 0) {
          var bb = list[idx];
          bb.name = row.name; bb.space = row.space || bb.space;
          bb.scale = Number(row.scale) || bb.scale; bb.panX = Number(row.pan_x); bb.panY = Number(row.pan_y);
          bb.note = row.note || ''; bb.versions = row.versions || bb.versions;
          if (bb.id === appActiveId()) {
            var nameEl = $('boardName');
            if (nameEl) nameEl.value = bb.name;
          }
        }
      }
      render();
    } finally { applyingRemote = false; }
    mirrorLocal();
  }

  /* ---------------- presence + cursores ---------------- */
  function cursorLayer() {
    var world = $('world');
    if (!world) return null;
    var layer = $('vertxRemoteCursors');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'vertxRemoteCursors';
      layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:9999;overflow:visible;';
      world.appendChild(layer);
    }
    return layer;
  }

  function showRemoteCursor(id, p) {
    var layer = cursorLayer();
    if (!layer || !p || typeof p.x !== 'number') return;
    var c = remoteCursors[id];
    if (!c) {
      var el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;transition:transform .08s linear;will-change:transform;';
      el.innerHTML = '<div style="width:0;height:0;border-left:9px solid ' + p.color + ';border-top:9px solid ' + p.color +
        ';border-right:9px solid transparent;border-bottom:9px solid transparent;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45));"></div>' +
        '<div style="display:inline-block;margin:2px 0 0 12px;padding:3px 9px;border-radius:999px;background:' + p.color +
        ';color:#fff;font:12px/1.5 system-ui,sans-serif;font-weight:700;white-space:nowrap;box-shadow:0 1px 8px rgba(0,0,0,.4);border:1.5px solid rgba(255,255,255,.85);">' + escapeHtml(p.name || 'alguém') + '</div>';
      layer.appendChild(el);
      c = remoteCursors[id] = { el: el };
    }
    c.el.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
    c.lastSeen = Date.now();
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function pruneCursors(presentIds) {
    Object.keys(remoteCursors).forEach(function (id) {
      if (presentIds && presentIds.indexOf(id) === -1) {
        if (remoteCursors[id].el && remoteCursors[id].el.parentNode) remoteCursors[id].el.parentNode.removeChild(remoteCursors[id].el);
        delete remoteCursors[id];
      }
    });
  }

  function joinPresence(boardId) {
    if (mode !== 'cloud' || !sb) return;
    try { if (presenceChannel) sb.removeChannel(presenceChannel); } catch (e) { /* sem canal */ }
    presenceChannel = null;
    if (!boardId) return;
    var ch = sb.channel('board-presence:' + boardId, { config: { presence: { key: clientId } } });
    ch.on('presence', { event: 'sync' }, function () {
      var state = ch.presenceState();
      var ids = Object.keys(state).filter(function (id) { return id !== clientId; });
      pruneCursors(ids);
      notifyPresence();
    });
    ch.on('presence', { event: 'leave' }, function (payload) {
      (payload.leftPresences || []).forEach(function (p) { pruneCursors(Object.keys(ch.presenceState())); });
      notifyPresence();
    });
    ch.on('broadcast', { event: 'cursor' }, function (payload) {
      var p = payload.payload || {};
      if (p.clientId && p.clientId !== clientId) showRemoteCursor(p.clientId, p);
    });
    ch.subscribe(function (status) {
      if (status === 'SUBSCRIBED') {
        try { ch.track({ name: myName, color: myColor, clientId: clientId, boardId: boardId }); } catch (e) { /* sem track */ }
        setTimeout(notifyPresence, 400);
      }
    });
    presenceChannel = ch;
  }

  /* ---------------- lista de quem está online (para a interface) ---------------- */
  var presenceListeners = [];
  function presenceList() {
    var out = [{ clientId: clientId, name: myName || 'Você', color: myColor, self: true }];
    if (presenceChannel) {
      try {
        var st = presenceChannel.presenceState();
        Object.keys(st).forEach(function (id) {
          if (id === clientId) return;
          (st[id] || []).forEach(function (p) {
            out.push({ clientId: id, name: p.name || 'alguém', color: p.color || '#6a0dad', self: false });
          });
        });
      } catch (e) { /* sem presence */ }
    }
    return out;
  }
  function notifyPresence() {
    var list = presenceList();
    presenceListeners.forEach(function (fn) { try { fn(list); } catch (e) { /* sem listener */ } });
  }

  function bindCursorBroadcast() {
    var vp = $('viewport');
    if (!vp) return;
    vp.addEventListener('pointermove', function (ev) {
      if (mode !== 'cloud' || !presenceChannel) return;
      var now = Date.now();
      if (now - lastCursorSent < CURSOR_THROTTLE_MS) return;
      lastCursorSent = now;
      try {
        var rect = vp.getBoundingClientRect();
        var scale = (window.state && window.state.scale) || 1;
        var panX = (window.state && window.state.panX) || 0;
        var panY = (window.state && window.state.panY) || 0;
        var x = (ev.clientX - rect.left - panX) / scale;
        var y = (ev.clientY - rect.top - panY) / scale;
        presenceChannel.send({ type: 'broadcast', event: 'cursor', payload: { clientId: clientId, name: myName, color: myColor, x: x, y: y } });
      } catch (e) { /* sem broadcast */ }
    });
  }

  /* ---------------- embrulhar funções do app ---------------- */
  function wrapAppFunctions() {
    function wrap(name, after) {
      try {
        var orig = window[name];
        if (typeof orig !== 'function' || orig.__vertxWrapped) return;
        var fn = function () {
          var r = orig.apply(window, arguments);
          try { after.apply(null, arguments); } catch (e) { /* sem after */ }
          return r;
        };
        fn.__vertxWrapped = true;
        window[name] = fn;
      } catch (e) { /* sem wrap */ }
    }
    wrap('commitChange', function () { markTouched(appActiveId()); scheduleSave(); });
    wrap('restore', function () { markTouched(appActiveId()); scheduleSave(); });
    wrap('createBoard', function () { var l = appBoards(); if (l.length) markTouched(l[l.length - 1].id); scheduleSave(); });
    wrap('deleteBoard', function (id) {
      scheduleSave();
      if (mode === 'cloud' && sb && id) {
        // Exclusão suave: o quadro some da lista, mas não é destruído — vira
        // "arquivado" (UPDATE) em vez de DELETE. Assim ninguém com o link
        // apaga quadros de forma definitiva, e dá para recuperar no banco.
        // Só arquiva na nuvem se o quadro realmente sumiu (2º clique de confirmação).
        var stillThere = appBoards().some(function (bb) { return bb.id === id; });
        if (!stillThere) {
          // O builder do Supabase só dispara a requisição quando a promise
          // é consumida — sem .then() o UPDATE nunca saía daqui.
          try { sb.from('boards').update({ archived_at: nowIso(), updated_by: clientId }).eq('id', id).then(function () {}, function () {}); } catch (e) { /* sem arquivar remoto */ }
        }
      }
    });
    wrap('switchBoard', function () {
      // Ao trocar de quadro: salva o anterior, entra na presence do novo.
      saveNow();
      setTimeout(function () { joinPresence(appActiveId()); }, 50);
    });
    var nameEl = $('boardName');
    if (nameEl) nameEl.addEventListener('input', function () { markTouched(appActiveId()); scheduleSave(); });
    window.addEventListener('beforeunload', function () { try { capture(); mirrorLocal(); } catch (e) { /* sem flush */ } });
  }

  /* ---------------- modos de operação ---------------- */
  function startLocal() {
    mode = 'local';
    loadDone = true;
    var had = restoreLocal();
    wrapAppFunctions();
    bindCursorBroadcast();
    setStatus(had ? 'Modo local — quadros restaurados deste navegador' : 'Modo local — sem Supabase', 'local');
  }

  function startCloud() {
    if (!window.supabase || !window.supabase.createClient) {
      setStatus('Supabase não carregou — modo local', 'error');
      startLocal();
      return;
    }
    try {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    } catch (e) {
      setStatus('Supabase inválido — modo local', 'error');
      startLocal();
      return;
    }
    mode = 'cloud';
    wrapAppFunctions();
    bindCursorBroadcast();

    dbChannel = sb.channel('vertx-board-db')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'board_elements' }, function (payload) { applyRemoteElement(payload); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'boards' }, function (payload) { applyRemoteBoard(payload); })
      .subscribe(function (status) {
        if (status === 'SUBSCRIBED') setStatus('Sincronizado ✓', 'cloud');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setStatus('Tempo real falhou — salvando local', 'error');
      });

    loadFromCloud().then(function () { joinPresence(appActiveId()); });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    if (started) return;
    started = true;
    buildStatusPill();
    // O script principal já criou os quadros iniciais; se ainda não, espera.
    var tries = 0;
    (function waitApp() {
      tries++;
      if ((typeof window.boards !== 'undefined' && window.boards.length) || tries > 20) {
        askName(false);
        if (configured) startCloud(); else startLocal();
      } else {
        setTimeout(waitApp, 150);
      }
    })();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* API pública (debug e uso futuro) */
  window.VertXBoardSync = {
    get mode() { return mode; },
    get clientId() { return clientId; },
    get myName() { return myName; },
    get myColor() { return myColor; },
    get configured() { return configured; },
    get loadDone() { return loadDone; },
    saveNow: function () { saveNow(); },
    loadFromCloud: function () { if (mode === 'cloud') return loadFromCloud(); return Promise.resolve(null); },
    setName: function (n) { myName = String(n || '').trim(); lsSet(LS_NAME, myName); notifyPresence(); },
    joinPresence: joinPresence,
    getPresence: presenceList,
    onPresence: function (fn) { if (typeof fn === 'function') { presenceListeners.push(fn); try { fn(presenceList()); } catch (e) { /* sem listener */ } } },
    changeName: function () { askName(true); }
  };
})();
