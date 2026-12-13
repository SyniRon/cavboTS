/* Panel script (spec #343, ADR 0013): the tag pickers. One plain file the
   binary serves; no framework, no build step. A page that never runs it
   posts each picker's tags as rendered, and the add and remove controls do
   nothing.

   A picker is the element carrying data-picker. Its tags list holds one
   [data-tag] per selected item, each with the hidden input the form posts.
   Its search list holds every candidate as a [data-option] row, rendered at
   load and hidden until the add control opens it. A row is shown when no
   tag carries its ID and its label contains the typed text. Choosing a row
   clones the picker's <template> into a tag; removing a tag re-offers the
   row, when the row exists: an unavailable role has none. A picker with
   data-options-from renders no rows of its own and copies them from the
   <template> with that ID, so the Settings page's rank pickers share one
   list of the guild's roles. A picker sends a change event each time its
   tags change, and takes a panel:select event carrying the IDs it is to
   hold, as the unsaved-edit block brings an edit back (issue #775). An ID
   with no row, as an unavailable role has none, comes back only while a tag
   still holds it. */
(function () {
  'use strict';

  var roots = document.querySelectorAll('[data-picker]');
  if (!roots.length) { return; }

  var pickers = 0;

  function setUp(root) {
    var single = root.hasAttribute('data-single');
    var tags = root.querySelector('[data-tags]');
    var add = root.querySelector('[data-add]');
    var search = root.querySelector('[data-search]');
    var input = root.querySelector('[data-search-input]');
    var list = root.querySelector('[data-list]');
    var empty = root.querySelector('[data-empty]');
    var none = root.querySelector('[data-none]');
    var blank = root.querySelector('[data-tag-template]');
    var shared = root.hasAttribute('data-options-from') &&
      document.getElementById(root.getAttribute('data-options-from'));
    if (shared) { list.appendChild(shared.content.cloneNode(true)); }
    var rows = Array.from(list.querySelectorAll('[data-option]'));
    var prefix = 'picker' + (++pickers) + '-';
    // active is the row the arrow keys point at, an index into the rows
    // shown by the last refresh.
    var active = 0;
    var shown = [];

    rows.forEach(function (row, i) { row.id = prefix + i; });
    list.id = prefix + 'list';
    add.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-controls', list.id);

    function selectedIDs() {
      var ids = {};
      tags.querySelectorAll('[data-tag]').forEach(function (tag) {
        ids[tag.getAttribute('data-tag')] = true;
      });
      return ids;
    }

    // refresh hides the rows a tag holds or the typed text rules out, and
    // marks the active row for the keyboard and the screen reader.
    function refresh() {
      var ids = selectedIDs();
      var q = input.value.trim().toLowerCase();
      shown = [];
      rows.forEach(function (row) {
        var label = row.getAttribute('data-label').toLowerCase();
        var hide = ids[row.getAttribute('data-option')] === true || (q !== '' && label.indexOf(q) === -1);
        row.hidden = hide;
        row.classList.remove('is-active');
        row.setAttribute('aria-selected', 'false');
        if (!hide) { shown.push(row); }
      });
      // Nothing shown is either no match for the typed text, or nothing
      // left to add.
      empty.hidden = shown.length > 0 || q === '';
      none.hidden = shown.length > 0 || q !== '';
      if (active >= shown.length) { active = shown.length - 1; }
      if (active < 0) { active = 0; }
      if (shown.length) {
        shown[active].classList.add('is-active');
        shown[active].setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', shown[active].id);
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function open() {
      search.hidden = false;
      add.setAttribute('aria-expanded', 'true');
      input.value = '';
      active = 0;
      refresh();
      input.focus();
      // The search hangs below the add control. Where it would run past the
      // bottom of the window, the page scrolls just far enough to show it.
      search.scrollIntoView({ block: 'nearest' });
    }

    function close() {
      search.hidden = true;
      add.setAttribute('aria-expanded', 'false');
    }

    // changed tells whoever listens, as the unsaved-edit block does, that
    // the tags changed.
    function changed() {
      root.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // tagFor makes a tag for the row from the picker's template and adds
    // it. A single picker drops its earlier tag first. The label goes in
    // each [data-label]: the one the tag shows, and the one in its remove
    // control's name, which the template already ends with the set the
    // picker edits.
    function tagFor(row) {
      var tag = blank.content.firstElementChild.cloneNode(true);
      var colour = row.getAttribute('data-colour');
      var label = row.getAttribute('data-label');
      var dot = tag.querySelector('.dot');
      tag.setAttribute('data-tag', row.getAttribute('data-option'));
      tag.querySelector('input').value = row.getAttribute('data-option');
      tag.querySelectorAll('[data-label]').forEach(function (el) { el.textContent = label; });
      if (dot && colour) {
        dot.classList.remove('dot--none');
        dot.style.background = colour;
      }
      if (single) {
        tags.querySelectorAll('[data-tag]').forEach(function (old) { old.remove(); });
      }
      tags.appendChild(tag);
    }

    // choose makes a tag for the row and hides the row.
    function choose(row) {
      tagFor(row);
      changed();
      if (single) {
        close();
        add.focus();
        return;
      }
      // A click leaves focus on the row, and hiding a focused row drops
      // focus out of the picker, which would close the search. Focus the
      // input first, then hide the row.
      input.focus();
      input.value = '';
      refresh();
    }

    add.addEventListener('click', function () {
      if (search.hidden) {
        open();
      } else {
        close();
        add.focus();
      }
    });

    input.addEventListener('input', function () {
      active = 0;
      refresh();
    });

    // move points the arrow keys at the row delta places away, within the
    // shown rows, and scrolls it into the list's view.
    function move(delta) {
      active = Math.min(Math.max(active + delta, 0), shown.length - 1);
      refresh();
      if (shown[active]) { shown[active].scrollIntoView({ block: 'nearest' }); }
    }

    input.addEventListener('keydown', function (e) {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          move(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          move(-1);
          break;
        case 'Enter':
          // Enter in a form's text input submits the form. Here it chooses.
          e.preventDefault();
          if (shown[active]) { choose(shown[active]); }
          break;
        case 'Escape':
          e.preventDefault();
          close();
          add.focus();
          break;
      }
    });

    list.addEventListener('click', function (e) {
      var row = e.target.closest('[data-option]');
      if (row && !row.hidden) { choose(row); }
    });

    tags.addEventListener('click', function (e) {
      var remove = e.target.closest('[data-remove]');
      if (!remove) { return; }
      remove.closest('[data-tag]').remove();
      changed();
      refresh();
      close();
      add.focus();
    });

    // A panel:select makes the tags the IDs it carries, without moving
    // focus.
    root.addEventListener('panel:select', function (e) {
      var ids = e.detail;
      tags.querySelectorAll('[data-tag]').forEach(function (tag) {
        if (ids.indexOf(tag.getAttribute('data-tag')) === -1) { tag.remove(); }
      });
      var held = selectedIDs();
      ids.forEach(function (id) {
        var row = rows.filter(function (r) { return r.getAttribute('data-option') === id; })[0];
        if (!held[id] && row) { tagFor(row); }
      });
      refresh();
    });

    // The search draws over the page, so closing it moves nothing a press
    // could land on (#937). Focus leaving the picker closes it, whatever
    // moved focus: a press, Tab, or a native dropdown.
    root.addEventListener('focusout', function (e) {
      if (!search.hidden && !root.contains(e.relatedTarget)) { close(); }
    });

    // A press that starts outside the picker, with any button, closes the
    // search as it starts, even where the press leaves focus in the search
    // box.
    document.addEventListener('mousedown', function (e) {
      if (!search.hidden && !root.contains(e.target)) { close(); }
    }, true);

    // Some presses inside the picker would move focus out of it, and each
    // keeps focus where it is. A press in the search on neither a row nor
    // the search box, as on the list's scrollbar, leaves focus in the search
    // box (#717). A right-click on a tag keeps the search open while its
    // menu shows (#804). On macOS a Control+click opens the menu too, and
    // reports the left button (#771). Safari focuses no button a press
    // lands on, so a press on the add control would take focus out and
    // close the search, and the click would open it again. Its click closes
    // the search instead (#917).
    root.addEventListener('mousedown', function (e) {
      var besideRows = search.contains(e.target) && e.target !== input && !e.target.closest('[data-option]');
      var tagMenu = (e.button === 2 || e.ctrlKey) && tags.contains(e.target);
      var addWhileOpen = !search.hidden && add.contains(e.target);
      if (besideRows || tagMenu || addWhileOpen) { e.preventDefault(); }
    });
  }

  roots.forEach(setUp);
})();

/* A reload never sends a form again, ADR 0019 (issues #770 and #775). A
   page the panel renders in answer to a form names on <main> the address
   that shows it as it stands. The script puts that address in the tab in
   place of the form's history entry as the page loads. It adds no entry,
   so one Back still leaves the page. A reload, a Back or a Forward that
   loads the page again then loads that address by GET: it sends nothing
   and shows no refusal note. The forum's 502 names the landing, and the
   unsaved-edit block puts the page the form was sent from in its place
   (issue #803). Without script the tab keeps the form's address, and a
   reload sends the form again after the browser asks. */
(function () {
  'use strict';

  var named = document.querySelector('main[data-address]');
  if (named) {
    history.replaceState(history.state, '', named.getAttribute('data-address'));
  }
})();
