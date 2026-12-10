const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(`${__dirname}/../index.html`, 'utf8');
const logic = html.split('// --- Shareable URL Logic ---')[1]
    .split('// --- Simple Image Upload Handler ---')[0];

function setup(search = '') {
    const fields = [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)].map((match) => {
        const attrs = Object.fromEntries([...match[2].matchAll(/([\w-]+)="([^"]*)"/g)]
            .map((attr) => [attr[1], attr[2]]));
        return { id: '', name: '', type: match[1], value: '', ...attrs,
            checked: /\bchecked\b/.test(match[2]), defaultChecked: /\bchecked\b/.test(match[2]) };
    });
    let tab = 'labor';
    const context = vm.createContext({ URL, URLSearchParams,
        window: { location: { href: `https://example.com/index.html${search}`, search } },
        document: { querySelectorAll: () => fields,
            getElementById: (id) => ({ classList: { contains: () => id === `${tab}-tab` } }) },
        switchTab: (value) => { tab = value; }
    });
    vm.runInContext(logic, context);
    return { fields, context, run: (code) => vm.runInContext(code, context) };
}

const privateKeys = ['mobile_number', 'personal_id', 'address', 'mailing_address',
    'bank_account_number', 'nda_personal_id', 'nda_address', 'company_nda_address'];

test('all editable fields are explicitly shareable or private; keys are unique', () => {
    const { fields, run } = setup();
    const keys = fields.filter((f) => f.type !== 'file').map((f) => f.id || f.name);
    assert.equal(new Set(keys).size, keys.length);
    for (const key of keys) {
        assert.ok(key);
        assert.ok(privateKeys.includes(key) || run(`SHAREABLE_FIELD_KEYS.has(${JSON.stringify(key)})`), key);
    }
});

test('share URL excludes private fields, images and stale URL parameters', () => {
    const { fields, run } = setup('?personal_id=old-secret&unknown=secret#signature');
    for (const field of fields) field.value = 'private-test-value';
    const url = new URL(run('buildShareableUrl()'));
    for (const key of [...privateKeys, 'unknown', 'labor_id_card_front', 'labor_id_card_back', 'signatureCanvas']) {
        assert.equal(url.searchParams.has(key), false, key);
    }
    assert.equal(url.hash, '');
    assert.equal(url.searchParams.get('name'), 'private-test-value');
});

test('private parameters are ignored even when supplied directly', () => {
    const params = new URLSearchParams(privateKeys.map((key) => [key, 'secret']));
    params.set('date', '2026-12-05'); // Preserve the existing date alias.
    const { fields, run } = setup(`?${params}`);
    run('applyUrlParamsToForm()');
    for (const key of privateKeys) assert.equal(fields.find((f) => (f.id || f.name) === key).value, '', key);
    assert.equal(fields.find((f) => f.id === 'labor_date').value, '2026-12-05');
});

test('all allowed fields round-trip including unchecked defaults, blanks and Chinese text', () => {
    const source = setup('?tab=nda');
    source.run('applyUrlParamsToForm()');
    const allowed = source.run('getShareableFields()');
    allowed.forEach((field, i) => {
        if (field.type === 'checkbox') field.checked = !field.defaultChecked;
        else field.value = i % 2 ? '' : '測試 & + # = 資料';
    });
    const url = new URL(source.run('buildShareableUrl()'));
    const target = setup(url.search);
    target.run('applyUrlParamsToForm()');
    assert.equal(target.run('getActiveTabName()'), 'nda');
    for (const field of allowed) {
        const restored = target.fields.find((f) => (f.id || f.name) === (field.id || field.name));
        assert.equal(restored[field.type === 'checkbox' ? 'checked' : 'value'],
            field[field.type === 'checkbox' ? 'checked' : 'value'], field.id || field.name);
    }
});


test('company NDA opens from its own URL and retains its fields', () => {
    const { fields, run } = setup('?tab=company-nda&company_nda_name=Example&company_nda_tax_id=12345678');
    run('applyUrlParamsToForm()');
    assert.equal(run('getActiveTabName()'), 'company-nda');
    assert.equal(fields.find((f) => f.id === 'company_nda_name').value, 'Example');
    assert.equal(fields.find((f) => f.id === 'nda_name').value, '');
    assert.equal(new URL(run('buildShareableUrl()')).searchParams.get('tab'), 'company-nda');
});

test('document IDs are unique and inline JavaScript parses', () => {
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(match[1]);
});

test('three tabs switch independently and each form exports its own form and filename', async () => {
    const nodes = new Map();
    function node(id) {
        if (!nodes.has(id)) {
            const classes = new Set();
            const attributes = new Map();
            nodes.set(id, { id, style: {}, listeners: {}, disabled: false,
                innerText: '', scrollWidth: 700, scrollHeight: 3000,
                getAttribute: (name) => attributes.has(name) ? attributes.get(name) : null,
                setAttribute: (name, value) => attributes.set(name, value),
                removeAttribute: (name) => attributes.delete(name),
                classList: {
                    add: (name) => classes.add(name), remove: (name) => classes.delete(name),
                    contains: (name) => classes.has(name),
                    toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name)
                },
                addEventListener(event, callback) { this.listeners[event] = callback; },
                querySelectorAll: () => []
            });
        }
        return nodes.get(id);
    }
    const buttons = ['labor-button', 'nda-button', 'company-nda-button'].map(node);
    const exports = [];
    const scrolls = [];
    const context = vm.createContext({ URL, URLSearchParams, Promise, console,
        window: { addEventListener() {}, scrollX: 0, scrollY: 640,
            scrollTo: (x, y) => scrolls.push([x, y]) },
        document: { body: node('body'), getElementById: node, querySelectorAll: () => buttons },
        html2pdf: () => {
            const result = {};
            const worker = { set(options) { result.options = options; return worker; },
                from(form) { result.form = form.id; return worker; },
                save() { exports.push(result); return Promise.resolve(); } };
            return worker;
        }
    });
    vm.runInContext([...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].at(-1)[1], context);
    for (const tab of ['company-nda', 'labor', 'nda']) {
        vm.runInContext(`switchTab('${tab}')`, context);
        for (const name of ['labor', 'nda', 'company-nda']) {
            assert.equal(node(`${name}-tab`).classList.contains('active'), name === tab);
        }
    }
    for (const [button, form, section, filename] of [
        ['downloadLaborPdfBtn', 'labor-form', 'labor-download-section', '宇鯨智能_勞務報酬單.pdf'],
        ['downloadNdaPdfBtn', 'nda-form', 'nda-download-section', '宇鯨智能_自然人NDA.pdf'],
        ['downloadCompanyNdaPdfBtn', 'company-nda-form', 'company-nda-download-section', '宇鯨智能_公司NDA.pdf']
    ]) {
        scrolls.length = 0;
        await node(button).listeners.click();
        const { options } = exports.at(-1);
        assert.equal(exports.at(-1).form, form);
        assert.equal(options.filename, filename);
        // Capture must ignore the page scroll position, and the page scroll is restored afterwards
        assert.equal(options.html2canvas.scrollX, 0);
        assert.equal(options.html2canvas.scrollY, 0);
        assert.deepEqual(scrolls, [[0, 0], [0, 640]]);
        // Canvas stays under the iOS Safari size limit
        assert.ok(options.html2canvas.scale <= 2);
        assert.ok(700 * 3000 * options.html2canvas.scale ** 2 <= 16000000);
        assert.equal(node(section).style.display, 'block');
        assert.equal(node(form).getAttribute('style'), null);
        assert.equal(node(button).disabled, false);
        assert.equal(node('body').classList.contains('pdf-export'), false);
    }
});
