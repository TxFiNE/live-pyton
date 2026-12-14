(() => {
  'use strict';

  const PYODIDE_VERSION = '314.0.8';
  const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
  const PYODIDE_SCRIPT = `${PYODIDE_BASE}pyodide.js`;
  const STORAGE_KEY = 'pystudio-lite-code-v1';
  const THEME_KEY = 'pystudio-lite-theme-v1';
  const STARTER_CODE = `# اولین برنامه‌ات در PyStudio Lite ✨\nname = input("اسمت چیه؟ ")\nprint("سلام", name)\nprint("به دنیای پایتون خوش اومدی!")\n`;

  const $ = (id) => document.getElementById(id);
  const editor = $('editor');
  const highlightCode = $('highlight').querySelector('code');
  const consoleOutput = $('consoleOutput');
  const runBtn = $('runBtn');
  const loadBtn = $('loadBtn');
  const runtimeStatus = $('runtimeStatus');
  const toast = $('toast');

  let pyodide = null;
  let enginePromise = null;
  let isRunning = false;
  let autoRunTimer = null;
  let saveTimer = null;
  let toastTimer = null;
  let currentFileName = 'main.py';
  let lastRunAt = null;
  let lastRunSucceeded = false;
  let outputDecoder = new TextDecoder('utf-8');
  let errorDecoder = new TextDecoder('utf-8');
  let stdoutBuffer = '';
  let stderrBuffer = '';
  let lastOutputNode = null;
  const MAX_OUTPUT_CHARS = 140000;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function setStatus(message) {
    runtimeStatus.textContent = message;
  }

  function updateNetworkBadge() {
    const badge = $('networkBadge');
    const online = navigator.onLine;
    badge.classList.toggle('online', online);
    badge.classList.toggle('offline', !online);
    badge.lastElementChild.textContent = online ? 'اتصال اینترنت برقرار' : 'آفلاین';
  }

  function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  }

  const keywords = new Set(('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield').split(' '));
  const builtins = new Set(('abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval filter float format frozenset getattr hasattr hash help hex id input int isinstance issubclass iter len list map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip').split(' '));
  const tokenRegex = /#[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Za-z_]\w*\b|\b\d+(?:\.\d+)?\b/g;

  function renderHighlight() {
    const source = editor.value;
    let html = '';
    let last = 0;
    for (const match of source.matchAll(tokenRegex)) {
      const token = match[0];
      const index = match.index ?? 0;
      html += escapeHtml(source.slice(last, index));
      let cls = '';
      if (token.startsWith('#')) cls = 'tok-comment';
      else if (/^("|'|\"\"\"|''')/.test(token)) cls = 'tok-string';
      else if (/^\d/.test(token)) cls = 'tok-number';
      else if (keywords.has(token)) cls = 'tok-keyword';
      else if (builtins.has(token)) cls = 'tok-builtin';
      else if (/^[A-Za-z_]\w*$/.test(token) && /\s*\(/.test(source.slice(index + token.length, index + token.length + 8))) cls = 'tok-function';
      html += cls ? `<span class="${cls}">${escapeHtml(token)}</span>` : escapeHtml(token);
      last = index + token.length;
    }
    html += escapeHtml(source.slice(last));
    highlightCode.innerHTML = html + (source.endsWith('\n') ? ' ' : '');
    updateLineNumbers();
  }

  function updateLineNumbers() {
    const count = Math.max(1, editor.value.split('\n').length);
    $('lineNumbers').textContent = Array.from({length: count}, (_, i) => i + 1).join('\n');
    $('lineNumbers').scrollTop = editor.scrollTop;
  }

  function updateCursorInfo() {
    const before = editor.value.slice(0, editor.selectionStart);
    const lines = before.split('\n');
    $('cursorInfo').textContent = `خط ${lines.length}، ستون ${lines[lines.length - 1].length + 1}`;
  }

  function syncEditorScroll() {
    const pre = $('highlight');
    pre.scrollTop = editor.scrollTop;
    pre.scrollLeft = editor.scrollLeft;
    $('lineNumbers').scrollTop = editor.scrollTop;
  }

  function saveLocally() {
    try {
      localStorage.setItem(STORAGE_KEY, editor.value);
      $('unsavedDot').hidden = true;
    } catch (error) {
      $('unsavedDot').hidden = false;
      showToast('ذخیره خودکار در این مرورگر در دسترس نیست. از دانلود فایل استفاده کن.');
    }
  }

  function handleEditorChange() {
    renderHighlight();
    updateCursorInfo();
    $('unsavedDot').hidden = false;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLocally, 350);
    if ($('autoRun').checked) {
      clearTimeout(autoRunTimer);
      autoRunTimer = setTimeout(() => runCode(), 1250);
    }
  }

  function appendOutput(text, kind = '') {
    if (!text) return;
    const welcome = consoleOutput.querySelector('.console-welcome');
    if (welcome) welcome.remove();
    if (!lastOutputNode || lastOutputNode.dataset.kind !== kind) {
      lastOutputNode = document.createElement('span');
      lastOutputNode.dataset.kind = kind;
      if (kind) lastOutputNode.className = kind;
      consoleOutput.appendChild(lastOutputNode);
    }
    lastOutputNode.textContent += text;
    if (consoleOutput.textContent.length > MAX_OUTPUT_CHARS) {
      const clipped = consoleOutput.textContent.slice(-MAX_OUTPUT_CHARS);
      consoleOutput.textContent = clipped;
      lastOutputNode = null;
    }
    consoleOutput.scrollTop = consoleOutput.scrollHeight;
  }

  function flushStreamBuffers() {
    if (stdoutBuffer) { appendOutput(stdoutBuffer); stdoutBuffer = ''; }
    if (stderrBuffer) { appendOutput(stderrBuffer, 'console-line-error'); stderrBuffer = ''; }
  }

  function appendSystem(text) {
    flushStreamBuffers();
    lastOutputNode = null;
    appendOutput(`\n${text}\n`, 'console-line-system');
    lastOutputNode = null;
  }
  function clearConsole() { consoleOutput.textContent = ''; lastOutputNode = null; stdoutBuffer = ''; stderrBuffer = ''; $('consoleHint').textContent = 'خروجی پاک شد'; }

  function getWorkerControlReady(registration) {
    if (navigator.serviceWorker.controller) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(Boolean(navigator.serviceWorker.controller)), 3500);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        clearTimeout(timer);
        resolve(true);
      }, {once: true});
      if (registration && registration.active && navigator.serviceWorker.controller) {
        clearTimeout(timer);
        resolve(true);
      }
    });
  }

  async function registerOfflineSupport() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) {
      setStatus('برای ذخیره آفلاین، سایت را از GitHub Pages یا localhost باز کن.');
      return false;
    }
    try {
      const registration = await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      return await getWorkerControlReady(registration);
    } catch (error) {
      console.warn('Service worker registration failed:', error);
      setStatus('ذخیره آفلاین فعال نشد؛ سایت همچنان با اینترنت کار می‌کند.');
      return false;
    }
  }

  function loadPyodideScript() {
    return new Promise((resolve, reject) => {
      if (typeof window.loadPyodide === 'function') return resolve();
      const existing = document.querySelector('script[data-pyodide-loader]');
      if (existing) {
        existing.addEventListener('load', resolve, {once: true});
        existing.addEventListener('error', () => reject(new Error('بارگذاری فایل موتور پایتون ناموفق بود.')), {once: true});
        return;
      }
      const script = document.createElement('script');
      script.src = PYODIDE_SCRIPT;
      script.crossOrigin = 'anonymous';
      script.dataset.pyodideLoader = 'true';
      script.onload = resolve;
      script.onerror = () => reject(new Error('دریافت موتور پایتون ناموفق بود. اتصال اینترنت را بررسی کن و دوباره تلاش کن.'));
      document.head.appendChild(script);
    });
  }

  async function ensureEngine() {
    if (pyodide) return pyodide;
    if (enginePromise) return enginePromise;
    enginePromise = (async () => {
      loadBtn.disabled = true;
      runBtn.disabled = true;
      $('loadBtnText').textContent = 'در حال آماده‌سازی…';
      setStatus('در حال بررسی ذخیره آفلاین و بارگذاری موتور پایتون…');
      appendSystem('در حال آماده‌سازی موتور پایتون. بار اول کمی زمان و اینترنت مصرف می‌شود.');
      try {
        const controlled = await registerOfflineSupport();
        if (!controlled && location.protocol !== 'file:') {
          appendSystem('هشدار: Service Worker کنترل صفحه را نگرفت؛ برای آفلاین ماندن یک‌بار صفحه را تازه‌سازی کن.');
        }
        await loadPyodideScript();
        pyodide = await window.loadPyodide({indexURL: PYODIDE_BASE});
        pyodide.setStdout({raw: (byte) => {
          const decoded = outputDecoder.decode(new Uint8Array([byte]), {stream: true});
          if (decoded) {
            stdoutBuffer += decoded;
            const lastBreak = stdoutBuffer.lastIndexOf('\n');
            if (lastBreak >= 0) { appendOutput(stdoutBuffer.slice(0, lastBreak + 1)); stdoutBuffer = stdoutBuffer.slice(lastBreak + 1); }
          }
        }});
        pyodide.setStderr({raw: (byte) => {
          const decoded = errorDecoder.decode(new Uint8Array([byte]), {stream: true});
          if (decoded) {
            stderrBuffer += decoded;
            const lastBreak = stderrBuffer.lastIndexOf('\n');
            if (lastBreak >= 0) { appendOutput(stderrBuffer.slice(0, lastBreak + 1), 'console-line-error'); stderrBuffer = stderrBuffer.slice(lastBreak + 1); }
          }
        }});
        pyodide.setStdin({stdin: () => { flushStreamBuffers(); return window.prompt('برنامه منتظر ورودی است؛ مقدار را بنویس:') ?? null; }, isatty: true});
        setStatus(`موتور پایتون ${PYODIDE_VERSION} آماده است.`);
        $('loadBtnText').textContent = 'موتور پایتون آماده است';
        loadBtn.classList.add('loaded');
        appendSystem(`موتور پایتون ${PYODIDE_VERSION} آماده است. اجرای کد امکان‌پذیر است.`);
        showToast('موتور پایتون آماده شد.');
        return pyodide;
      } catch (error) {
        pyodide = null;
        enginePromise = null;
        setStatus('آماده‌سازی ناموفق بود؛ اتصال یا حافظه سایت را بررسی کن.');
        $('loadBtnText').textContent = 'تلاش دوباره برای بارگذاری';
        appendOutput(`\nخطا در آماده‌سازی: ${error.message || error}\n`, 'console-line-error');
        throw error;
      } finally {
        loadBtn.disabled = false;
        runBtn.disabled = false;
      }
    })();
    return enginePromise;
  }

  async function runCode() {
    clearTimeout(autoRunTimer);
    if (isRunning) return;
    const source = editor.value;
    if (!source.trim()) { showToast('اول کمی کد بنویس!'); return; }
    try {
      await ensureEngine();
    } catch (_) { return; }
    isRunning = true;
    runBtn.disabled = true;
    runBtn.innerHTML = '<span class="play-triangle">◌</span><span>در حال اجرا…</span>';
    const started = performance.now();
    lastRunAt = Date.now();
    lastRunSucceeded = false;
    outputDecoder = new TextDecoder('utf-8');
    errorDecoder = new TextDecoder('utf-8');
    stdoutBuffer = '';
    stderrBuffer = '';
    lastOutputNode = null;
    appendSystem('اجرای برنامه جدید');
    $('consoleHint').textContent = 'برنامه در حال اجراست…';
    setStatus('کد در محیط پایتون مرورگر اجرا می‌شود.');
    try {
      pyodide.globals.set('_pystudio_source', source);
      pyodide.globals.set('_pystudio_timeout', Number($('timeoutSelect').value));
      await pyodide.runPythonAsync(`
import sys as _pystudio_sys
import time as _pystudio_time
import ast as _pystudio_ast
_pystudio_deadline = _pystudio_time.monotonic() + float(_pystudio_timeout)
def _pystudio_trace(frame, event, arg):
    if event == "line" and _pystudio_time.monotonic() > _pystudio_deadline:
        raise TimeoutError("زمان اجرای مجاز تمام شد. اگر کد عمداً طولانی است، مهلت اجرا را بیشتر کن.")
    return _pystudio_trace
_pystudio_sys.settrace(_pystudio_trace)
try:
    if "_pystudio_globals" not in globals():
        _pystudio_globals = {"__name__": "__main__", "__file__": "main.py"}
    _pystudio_compiled = compile(_pystudio_source, "main.py", "exec", flags=_pystudio_ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    _pystudio_result = eval(_pystudio_compiled, _pystudio_globals, _pystudio_globals)
    if hasattr(_pystudio_result, "__await__"):
        await _pystudio_result
finally:
    _pystudio_sys.settrace(None)
_pystudio_sys.stdout.flush()
_pystudio_sys.stderr.flush()
      `);
      lastRunSucceeded = true;
      flushStreamBuffers();
      setStatus('اجرا با موفقیت تمام شد.');
      appendSystem('پایان اجرا · بدون خطا');
    } catch (error) {
      flushStreamBuffers();
      const message = error && error.message ? error.message : String(error);
      lastOutputNode = null;
      appendOutput(`\n${message}\n`, 'console-line-error');
      setStatus('اجرای برنامه با خطا متوقف شد.');
      appendSystem('پایان اجرا · خطا');
    } finally {
      flushStreamBuffers();
      const elapsed = ((performance.now() - started) / 1000).toFixed(2);
      $('runTime').textContent = `${elapsed} ثانیه`;
      $('consoleHint').textContent = lastRunSucceeded ? 'اجرا کامل شد' : 'برای جزئیات بیشتر، خروجی بالا را ببین';
      runBtn.disabled = false;
      runBtn.innerHTML = '<span class="play-triangle">▶</span><span>اجرای کد</span><kbd>F5</kbd>';
      isRunning = false;
    }
  }

  function downloadCode() {
    const blob = new Blob([editor.value], {type: 'text/x-python;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = currentFileName.endsWith('.py') ? currentFileName : `${currentFileName}.py`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    saveLocally();
    showToast('فایل پایتون ذخیره شد.');
  }

  function loadSnippet(name) {
    const snippets = {
      hello: `# سلام دنیا\nprint("Hello, World!")\nprint("سلام دنیا!")\n`,
      input: `# دریافت ورودی فارسی\nname = input("اسمت چیه؟ ")\ncity = input("کدوم شهری؟ ")\nprint("سلام", name)\nprint("از", city, "به دنیای پایتون خوش اومدی!")\n`,
      loop: `# حلقه و شرط\nfor number in range(1, 6):\n    if number % 2 == 0:\n        print(number, "زوج است")\n    else:\n        print(number, "فرد است")\n`,
      function: `# تعریف تابع\ndef greet(name):\n    return f"سلام {name}! خوش اومدی."\n\nprint(greet("دوست من"))\n`
    };
    if (!snippets[name]) return;
    editor.value = snippets[name];
    currentFileName = 'main.py';
    $('fileLabel').textContent = `${currentFileName} · ذخیره خودکار در همین مرورگر`;
    $('tabFileName').textContent = currentFileName;
    handleEditorChange();
    editor.focus();
  }

  function openFilePicker() { $('fileInput').click(); }

  async function handleFile(file) {
    if (!file) return;
    try {
      editor.value = await file.text();
      currentFileName = file.name.endsWith('.py') ? file.name : `${file.name}.py`;
      $('fileLabel').textContent = `${currentFileName} · ذخیره خودکار در همین مرورگر`;
      $('tabFileName').textContent = currentFileName;
      handleEditorChange();
      showToast('فایل با موفقیت باز شد.');
    } catch (error) {
      showToast('باز کردن فایل ناموفق بود.');
    }
  }

  function newCode() {
    if (editor.value.trim() && !confirm('کد فعلی با نمونه خالی جایگزین شود؟ نسخه فعلی در ذخیره خودکار باقی می‌ماند.')) return;
    editor.value = '# کد جدیدت را اینجا بنویس\n';
    currentFileName = 'main.py';
    $('fileLabel').textContent = `${currentFileName} · ذخیره خودکار در همین مرورگر`;
    $('tabFileName').textContent = currentFileName;
    handleEditorChange();
    editor.focus();
  }

  function applyTheme() {
    const theme = localStorage.getItem(THEME_KEY) || 'dark';
    document.body.classList.toggle('light', theme === 'light');
    $('themeBtn').textContent = theme === 'light' ? '☾' : '◐';
  }

  function toggleTheme() {
    const next = document.body.classList.contains('light') ? 'dark' : 'light';
    localStorage.setItem(THEME_KEY, next);
    applyTheme();
  }

  function setupEvents() {
    editor.addEventListener('input', handleEditorChange);
    editor.addEventListener('scroll', syncEditorScroll);
    editor.addEventListener('click', updateCursorInfo);
    editor.addEventListener('keyup', updateCursorInfo);
    editor.addEventListener('select', updateCursorInfo);
    $('runBtn').addEventListener('click', runCode);
    $('loadBtn').addEventListener('click', () => ensureEngine().catch(() => {}));
    $('clearBtn').addEventListener('click', () => { clearConsole(); $('consoleHint').textContent = 'خروجی پاک شد'; });
    $('downloadBtn').addEventListener('click', downloadCode);
    $('openBtn').addEventListener('click', openFilePicker);
    $('fileInput').addEventListener('change', (event) => handleFile(event.target.files && event.target.files[0]));
    $('newBtn').addEventListener('click', newCode);
    $('snippetSelect').addEventListener('change', (event) => { loadSnippet(event.target.value); event.target.value = ''; });
    $('fontSize').addEventListener('input', (event) => { document.documentElement.style.setProperty('--code-font', `${event.target.value}px`); });
    $('themeBtn').addEventListener('click', toggleTheme);
    window.addEventListener('online', updateNetworkBadge);
    window.addEventListener('offline', updateNetworkBadge);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'F5' || (event.ctrlKey && event.key === 'Enter')) {
        event.preventDefault();
        runCode();
      }
      if (event.key === 'Tab' && event.target === editor) {
        event.preventDefault();
        const start = editor.selectionStart;
        const end = editor.selectionEnd;
        editor.setRangeText('    ', start, end, 'end');
        handleEditorChange();
      }
    });
  }

  function init() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      editor.value = saved === null ? STARTER_CODE : saved;
    } catch (_) {
      editor.value = STARTER_CODE;
    }
    applyTheme();
    updateNetworkBadge();
    renderHighlight();
    updateCursorInfo();
    setupEvents();
    // Register the service worker at startup so the application shell itself is cached.
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Offline support unavailable:', error));
    }
    if (!navigator.onLine) {
      setStatus('آفلاین هستی؛ اگر قبلاً موتور پایتون را بارگذاری کرده باشی، می‌توانی اجرا کنی.');
      $('loadBtnText').textContent = 'تلاش برای بارگذاری از حافظه';
    }
  }

  init();
})();
