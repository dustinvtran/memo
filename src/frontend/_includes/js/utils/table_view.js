/**
 * @file The only part of a list table that touches an element: it draws what
 * `utils/table_model.js` decides, and hands the reader's clicks back to it.
 *
 * There is deliberately no state here. Every event does the same three things —
 * ask the model for the next state, redraw from it, and tell the caller — so
 * that the interesting half stays testable without a DOM and would survive a
 * framework being adopted. See the file comment in `table_model.js`.
 *
 * `Utils.html` escapes every interpolated value and passes markup through
 * untouched (#272), which is what lets a cell formatter's output be
 * interpolated straight into a row: the ones that build markup return an `html`
 * template and are trusted, and the ones that hand back a stored number or a
 * user's override return the value itself and are escaped. Nothing here needs
 * `escapeHtml`, and nothing here may `.join('')` an array of templates.
 */

const { html } = Utils
const { icon } = Icons

/**
 * Draws a table into the element `selector` names, and answers with the handle
 * `components/list/list.js` uses to keep the sublists' search boxes in step.
 *
 * The settings are the ones the two callers pass, and they are a small subset
 * of what bootstrap-table took: `columns`, `sortName` / `sortOrder`,
 * `showHeader`, `showColumns`, `search` / `searchText` / `onSearch`, and
 * `detailView` / `detailFormatter` / `onExpandRow`. `label` is the one
 * addition rather than an inheritance — see `chrome` below.
 * @type {(selector: string, rows: object[], settings: object) => object}
 */
const initTable = (selector, rows, settings) => {
  const root = document.querySelector(selector)
  if (!root) return NO_TABLE

  const options = { showHeader: true, ...settings }
  let state = TableModel.table({
    columns: options.columns,
    rows,
    searchText: options.searchText ?? '',
    sortField: options.sortName,
    sortOrder: options.sortOrder ?? 'asc',
  })

  root.classList.add('entry-table')
  root.innerHTML = String(chrome(state, options))

  const grid = root.querySelector('table')
  const searchBox = root.querySelector('.entry-table-search')

  // The checkboxes are drawn once and then left to the browser, so `checked` is
  // set here rather than written into the markup — an attribute is checked by
  // being present at all, and `checked="${false}"` is still checked.
  root.querySelectorAll('.entry-table-columns input').forEach((box) => {
    box.checked = fieldIsVisible(state, box.dataset.field)
  })

  const draw = () => {
    const { rows: visible, abandoned } = TableModel.visibleRows(state)
    grid.innerHTML = String(html`
      ${header(state, options)}${body(state, options, visible, abandoned)}
    `)
  }

  /**
   * Opens or closes one row's comment panel.
   *
   * The panel is filled after the redraw rather than by the formatter, because
   * what goes in it comes from the network: `detailFormatter` writes a panel
   * naming its entry in `data-` attributes and `onExpandRow` — `includeReviewIn`
   * in `utils/tables.js` — reads them back and fetches the note. That split is
   * #219: the panel used to carry an inline `<script>` that jQuery ran through
   * `eval`, which `script-src` in `_headers` refuses as surely as it refuses
   * `'unsafe-inline'`.
   *
   * Only this row's caret and panel are touched, not the whole table. A
   * redraw rebuilds every open panel from `detailFormatter`, which is the
   * empty frame and not the note in it, and only the panel just clicked was
   * filled again: open a second row and the first went blank, close one and
   * the other did. Refilling them all on every click would fetch every open
   * review again, which is what the model closes them on a sort to avoid.
   */
  const toggleDetail = (dbRef) => {
    const opening = !TableModel.isExpanded(state, dbRef)
    state = TableModel.withExpanded(state, dbRef, opening)

    const ref = CSS.escape(dbRef)
    const caret = grid.querySelector(`.detail-icon[data-ref="${ref}"]`)
    const row = state.rows.find((candidate) => candidate.dbRef === dbRef)
    if (!caret || !row) return draw()

    // The button is updated rather than replaced, so a keyboard reader's focus
    // stays where it was.
    caret.setAttribute('aria-expanded', String(opening))
    caret.innerHTML = String(icon(opening ? CARET_OPEN : CARET_CLOSED))

    grid.querySelector(`tr.detail-view[data-ref="${ref}"]`)?.remove()
    if (!opening) return

    const dataRow = caret.closest('tr')
    const index = Number(dataRow.dataset.index)
    dataRow.insertAdjacentHTML('afterend', String(detailRow(row, index, state, options)))
    const panel = grid.querySelector(`tr.detail-view[data-ref="${ref}"] > td`)
    if (panel) options.onExpandRow?.(panel)
  }

  const applySearch = (text) => {
    if (text === state.searchText) return
    state = TableModel.withSearch(state, text)
    draw()
  }

  // One listener on the table's own container, rather than one per row: the
  // rows are rebuilt on every search, sort and column toggle, and a handler
  // bound to a row would go with them. It is `addEventListener` on an element
  // this file created rather than an `onclick` in the markup for the same
  // reason as the panel above — see #219 — and it is scoped to this table so
  // that a page of four sublists ends up with four listeners rather than four
  // copies of one on `document`.
  //
  // The controls inside are `<button type="button">`s, so a keyboard reaches
  // them and Enter or Space arrives here as the same click a mouse sends
  // (#484, #485). A heading is still matched by its `th` rather than by its
  // button, so a click on the cell's padding sorts as it always has.
  //
  // A redraw replaces the button that was pressed, and focus on a removed
  // element falls back to `<body>`: a keyboard reader who sorted would have to
  // Tab back in from the top of the page to sort the other way. So focus is
  // handed to the new copy — but only when the old one had it, which leaves
  // the url anchor's scripted `.click()` in `list/index.js` to do its own
  // scrolling.
  root.addEventListener('click', (event) => {
    const caret = event.target.closest?.('.detail-icon')
    if (caret) {
      const focused = caret === document.activeElement
      toggleDetail(caret.dataset.ref)
      if (focused) {
        grid.querySelector(`.detail-icon[data-ref="${CSS.escape(caret.dataset.ref)}"]`)?.focus()
      }
      return
    }

    const heading = event.target.closest?.('th.sortable')
    if (heading) {
      const focused = heading.contains(document.activeElement)
      state = TableModel.withSortOn(state, heading.dataset.field)
      draw()
      if (focused) {
        grid.querySelector(`th[data-field="${CSS.escape(heading.dataset.field)}"] > button`)?.focus()
      }
    }
  })

  root.addEventListener('change', (event) => {
    const box = event.target.closest?.('.entry-table-columns input')
    if (!box) return
    // The search runs against the columns the reader can see, so unhiding
    // Actors has to make `pacino` match — which it does, because the redraw
    // below asks the model for the rows again rather than reusing them.
    state = TableModel.withColumn(state, box.dataset.field, box.checked)
    draw()
  })

  let searchTimer
  searchBox?.addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      applySearch(searchBox.value)
      options.onSearch?.(searchBox.value)
    }, SEARCH_DEBOUNCE_MS)
  })

  closeMenusOnOutsideClick()
  draw()

  return {
    /**
     * The same search, arrived at from somewhere else — the sibling sublists,
     * which are one list cut up by status and have to agree. It deliberately
     * does not call `onSearch` back, which is what stops four tables telling
     * each other about the same keystroke for ever.
     */
    setSearch: (text) => {
      if (searchBox) searchBox.value = text
      applySearch(text)
    },
  }
}

TableView = {
  initTable,
}

///////////////////////////////////////////////////////////////////////////////

/**
 * How long after the last keystroke the search runs. bootstrap-table waited
 * half a second, which on a list of a few hundred rows is a pause you can feel;
 * the filter itself is budgeted at 250ms in `utils/entry_search.js`, so this
 * only has to be long enough that a word is not searched for letter by letter.
 */
const SEARCH_DEBOUNCE_MS = 200

/** The carets the caret column draws, which is what it used to reach for
 *  through `window.icons` and bootstrap-table's `icons` option. */
const CARET_CLOSED = 'caret-down'
const CARET_OPEN = 'caret-up'

/** The model's two sort orders, in the words `aria-sort` takes. */
const ARIA_SORT = { asc: 'ascending', desc: 'descending' }

/** What `initTable` answers when the element it was pointed at is not there. */
const NO_TABLE = { setSearch: () => undefined }

/**
 * The parts that are drawn once: the toolbar, and the table to redraw into.
 *
 * The wrapper scrolls sideways on a narrow viewport — a full list is wider
 * than a phone — and a scrolling box that nothing can focus is reachable only
 * with a pointer, so the columns past the fold are unreachable from a
 * keyboard (#400, WCAG 2.1.1). `tabindex="0"` is what fixes that, and
 * `role="region"` with a name is what stops the new tab stop being an
 * unexplained one: a focusable `div` with no accessible name announces
 * nothing and is arguably worse than leaving it alone.
 *
 * So the name is required rather than defaulted. Both callers have a real
 * heading to hand — the status a sublist is cut by, the type a profile
 * summary is for — and a table with no `label` gets no `tabindex` either,
 * which keeps the two halves of the fix from coming apart.
 */
const chrome = (state, options) => html`
  ${options.search || options.showColumns ? toolbar(state, options) : ''}
  <div class="entry-table-scroll"${scrollRegionAttributes(options)}>
    <table></table>
  </div>
`

/**
 * The three attributes above as markup, or nothing at all when the table was
 * given no name to put in the third.
 * @type {(options: object) => object}
 */
const scrollRegionAttributes = (options) =>
  options.label
    ? html` tabindex="0" role="region" aria-label="${options.label} table"`
    : html``

const toolbar = (state, options) => html`
  <div class="entry-table-toolbar">
    ${options.showColumns ? columnsMenu(state) : ''}
    ${options.search ? searchInput(state) : ''}
  </div>
`

/**
 * A `<details>`, so the menu opens and closes with no script at all.
 *
 * This was the last consumer of Bootstrap's dropdown JS — the only thing on the
 * site that ever called into `bootstrap.min.js`, and only because
 * bootstrap-table built its Columns button out of it.
 */
const columnsMenu = (state) => html`
  <details class="entry-table-columns">
    <summary>Columns ${icon('caret-down')}</summary>
    <div class="entry-table-columns-menu">
      ${TableModel.switchableColumns(state).map((column) => html`
        <label>
          <input type="checkbox" data-field="${column.field}"> <span>${column.title}</span>
        </label>
      `)}
    </div>
  </details>
`

const searchInput = (state) => html`
  <input
    class="entry-table-search"
    type="search"
    value="${state.searchText}"
    placeholder="${TableModel.SEARCH_PLACEHOLDER}"
    aria-label="${TableModel.SEARCH_PLACEHOLDER}"
    autocomplete="off">
`

const header = (state, options) =>
  options.showHeader
    ? html`
      <thead>
        <tr>
          ${options.detailView ? html`<th class="entry-table-caret"></th>` : ''}
          ${TableModel.visibleColumns(state).map((column) => headerCell(column, state))}
        </tr>
      </thead>
    `
    : ''

/**
 * A heading, and for a sortable one a button to sort by it and the order it is
 * sorted in (#484). The button is what a keyboard can reach — a bare `th` with
 * a click handler is a control only a pointer can use — and `aria-sort` is what
 * a screen reader hears, where the caret `main.css` draws is all a sighted
 * reader gets. It sits on the `th` rather than the button because that is
 * where table semantics read it from, and a sortable heading that is not the
 * sorted one says `none`.
 */
const headerCell = (column, state) =>
  column.sortable
    ? html`
      <th
        class="${headerClasses(column, state)}"
        style="${alignStyle(column)}"
        aria-sort="${ariaSort(column, state)}"
        data-field="${column.field}"><button type="button">${column.title}</button></th>
    `
    : html`
      <th
        class="${headerClasses(column, state)}"
        style="${alignStyle(column)}"
        data-field="${column.field}">${column.title}</th>
    `

const ariaSort = (column, state) =>
  state.sortField === column.field ? ARIA_SORT[state.sortOrder] ?? 'none' : 'none'

const headerClasses = (column, state) =>
  [
    column.sortable ? 'sortable' : '',
    column.sortable && state.sortField === column.field ? state.sortOrder : '',
  ]
    .filter(Boolean)
    .join(' ')

const body = (state, options, rows, abandoned) => html`
  <tbody>
    ${rows.length === 0
      ? emptyRow(state, options, abandoned)
      : rows.map((row, index) => rowPair(row, index, state, options))}
  </tbody>
`

const emptyRow = (state, options, abandoned) => html`
  <tr class="no-records-found">
    <td colspan="${columnCount(state, options)}">${TableModel.noMatchesText(abandoned)}</td>
  </tr>
`

/** A row, and the comment panel under it when it is open. */
const rowPair = (row, index, state, options) => html`
  ${dataRow(row, index, state, options)}
  ${TableModel.isExpanded(state, row.dbRef) ? detailRow(row, index, state, options) : ''}
`

const dataRow = (row, index, state, options) => html`
  <tr data-index="${index}">
    ${options.detailView ? caretCell(row, state) : ''}
    ${TableModel.visibleColumns(state).map((column) => cell(column, row, index))}
  </tr>
`

/**
 * The caret names its row in a `data-` attribute, the way the edit button in
 * `utils/columns.js` does, so that the handler above has an id rather than a
 * position — a sort moves the rows and does not move the ids.
 *
 * A button rather than the `<a href="#">` it was, because it navigates nowhere
 * and a link that does not navigate is announced as one anyway; and one that
 * says whether its panel is open (#485), which the swapped icon only ever told
 * a reader who could see it. `aria-controls` names the panel even while it is
 * shut and so not in the document, which `aria-expanded="false"` is what makes
 * allowable.
 */
const caretCell = (row, state) => html`
  <td class="entry-table-caret">
    <button
      type="button"
      class="detail-icon"
      aria-label="Comments"
      aria-expanded="${String(TableModel.isExpanded(state, row.dbRef))}"
      aria-controls="${detailId(row)}"
      data-ref="${row.dbRef}">
      ${icon(TableModel.isExpanded(state, row.dbRef) ? CARET_OPEN : CARET_CLOSED)}
    </button>
  </td>
`

/** The comment panel's id, which is its caret's `aria-controls`. An entry is
 *  in one sublist only, so its id is unique on the page. */
const detailId = (row) => `entry-comments-${row.dbRef}`

const detailRow = (row, index, state, options) => html`
  <tr class="detail-view" id="${detailId(row)}" data-ref="${row.dbRef}">
    <td colspan="${columnCount(state, options)}">${options.detailFormatter?.(index, row)}</td>
  </tr>
`

const cell = (column, row, index) => html`
  <td style="${cellStyle(column, row, index)}">${cellContent(column, row, index)}</td>
`

/**
 * A column with no formatter draws the value it names, and a formatter that
 * answers with nothing draws a dash — which is bootstrap-table's `undefinedText`
 * and what a book with no page count has always shown.
 */
const cellContent = (column, row, index) => {
  const value = TableModel.valueAt(row, column.field)
  const content = column.formatter
    ? formatted(column, value, row, index)
    : value
  return content === null || content === undefined ? TableModel.EMPTY_CELL : content
}

/**
 * One cell's formatter, and a dash if it throws.
 *
 * `draw` builds the whole `<tbody>` as one template before it assigns it, so
 * without this a formatter that throws on one row's stored value costs the
 * table rather than the cell: `grid.innerHTML` is never reached, the rows on
 * screen are the ones from before the redraw, and the state that caused it is
 * already committed — so every later search, sort and column toggle rebuilds
 * through the same cell and throws again. Ticking Publishers on a books list
 * did exactly that (#292), and the reader is given no way back but a reload.
 *
 * A cell has no way to know what any given formatter needs, so it cannot
 * repair one. What it can do is refuse to let one cell decide whether the
 * other few thousand get drawn.
 *
 * `console.error` rather than a silent dash: a formatter throwing is a bug in
 * the formatter or a shape in the database nobody has seen yet, and both are
 * worth finding. A dash is what the reader sees, and it is what an absent
 * value has always drawn — this is the cell admitting it has nothing, not the
 * table pretending nothing happened.
 */
const formatted = (column, value, row, index) => {
  try {
    return column.formatter(value, row, index, column.field)
  } catch (error) {
    console.error(
      `formatter for column "${column.field}" threw on entry ${row?.dbRef}`,
      error
    )
    return undefined
  }
}

const cellStyle = (column, row, index) =>
  [
    alignStyle(column),
    ...Object.entries(column.cellStyle?.(
      TableModel.valueAt(row, column.field), row, index, column.field
    )?.css ?? {}).map(([property, value]) => `${property}: ${value}`),
  ]
    .filter(Boolean)
    .join('; ')

const alignStyle = (column) => (column.align ? `text-align: ${column.align}` : '')

const columnCount = (state, options) =>
  TableModel.visibleColumns(state).length + (options.detailView ? 1 : 0)

const fieldIsVisible = (state, field) =>
  state.columns.some((column) => column.field === field && column.visible)

/**
 * A `<details>` stays open until it is clicked again, where Bootstrap's
 * dropdown closed on a click anywhere else. One handler for the page restores
 * that; installed on first use rather than at load, so a page with no table on
 * it never adds it.
 */
let menuCloserInstalled = false

const closeMenusOnOutsideClick = () => {
  if (menuCloserInstalled) return
  menuCloserInstalled = true

  document.addEventListener('click', (event) => {
    document.querySelectorAll('details.entry-table-columns[open]').forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false
    })
  })
}
