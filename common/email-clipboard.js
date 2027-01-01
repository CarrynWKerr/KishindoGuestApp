// Email-only clipboard formatter. Lodge handover and other copy actions stay plain text.
(function (root) {
  'use strict';
  const typography = "font-family:Monaco,Menlo,Consolas,'Courier New',monospace;font-size:13px;font-weight:400;line-height:1.8;color:#484848;";
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  function payload(value) {
    const text = String(value ?? '');
    // NBSPs preserve padded reservation columns even in Outlook's HTML editor,
    // which may ignore white-space:pre-wrap. Ordinary word spaces may wrap.
    const body = text.replace(/\r\n?|\u2028|\u2029/g, '\n').split('\n').map(line => {
      const escaped = escape(line.replace(/\t/g, '    '));
      return escaped.replace(/^ +| {2,}| +$/g, spaces => '&nbsp;'.repeat(spaces.length));
    }).join('<br>');
    // Table-cell borders and padding survive Outlook/Word paste more reliably
    // than a styled PRE or external stylesheet. All content is escaped text.
    const html = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0;background-color:#ffffff;"><tbody><tr><td valign="top" style="border:1px solid #8A573F;border-radius:3px;padding:20px;background-color:#ffffff;${typography}mso-line-height-rule:at-least;overflow-wrap:break-word;word-wrap:break-word;"><span style="${typography}">${body}</span></td></tr></tbody></table>`;
    return { text, html };
  }
  function legacyCopy(formats, doc) {
    const selection = doc?.getSelection?.();
    if (!selection || !doc.body || !doc.execCommand) return false;
    const saved = Array.from({length:selection.rangeCount}, (_, i) => selection.getRangeAt(i).cloneRange());
    const holder = doc.createElement('div');
    holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;pointer-events:none;';
    holder.setAttribute('aria-hidden', 'true');
    holder.innerHTML = formats.html;
    let wrote = false;
    const onCopy = event => {
      if (!event.clipboardData) return;
      event.clipboardData.setData('text/html', formats.html);
      event.clipboardData.setData('text/plain', formats.text);
      event.preventDefault();
      wrote = true;
    };
    doc.body.appendChild(holder);
    try {
      const range = doc.createRange();
      range.selectNodeContents(holder);
      selection.removeAllRanges();
      selection.addRange(range);
      doc.addEventListener('copy', onCopy);
      return doc.execCommand('copy') && wrote;
    } catch (_) {
      return false;
    } finally {
      doc.removeEventListener('copy', onCopy);
      holder.remove();
      selection.removeAllRanges();
      saved.forEach(range => selection.addRange(range));
    }
  }
  async function copy(value, env = root) {
    const formats = payload(value);
    if (!formats.text.trim()) throw new Error('There is no email to copy.');
    if (env.navigator?.clipboard?.write && env.ClipboardItem && env.Blob) {
      try {
        await env.navigator.clipboard.write([new env.ClipboardItem({
          'text/html': new env.Blob([formats.html], {type:'text/html'}),
          'text/plain': new env.Blob([formats.text], {type:'text/plain'})
        })]);
        return;
      } catch (_) { /* Try the legacy rich-copy event, never a silent plain-only copy. */ }
    }
    if (legacyCopy(formats, env.document)) return;
    throw new Error('Formatted copy was blocked by your browser. Highlight the email preview and copy it manually, then paste using Keep Source Formatting.');
  }
  root.ReservationEmailClipboard = Object.freeze({ payload, copy });
})(globalThis);
