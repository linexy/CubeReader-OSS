import { describe, expect, it } from 'vitest';
import { parseXml, record, validateXml, xmlText } from '../../apps/server/src/epub/xml';

describe('EPUB XML diagnostics', () => {
  it.each([
    '<!DOCTYPE html>',
    '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN"\r\n "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">',
    "<!DOCTYPE html SYSTEM 'https://example.invalid/xhtml.dtd'>",
  ])('accepts a document type without loading its DTD: %s', (doctype) => {
    const source = `<?xml version="1.0"?>\n${doctype}\n<html><body>Cover &amp; text</body></html>`;
    const validated = validateXml(Buffer.from(source), 'OEBPS/Text/cover_page.xhtml');
    expect(validated).not.toContain('<!DOCTYPE');
    expect(validated).toContain('<html>');
    expect(record(parseXml(Buffer.from(source)).html).body).toBe('Cover & text');
  });

  it.each([
    '<!DOCTYPE html [<!ENTITY x "expanded">]><html>&x;</html>',
    '<!DOCTYPE html [<!ENTITY x SYSTEM "file:///etc/passwd">]><html>&x;</html>',
    '<!DOCTYPE html [<!ELEMENT html ANY>]><html/>',
    '<!DOCTYPE html><!DOCTYPE html><html/>',
    '<html><!DOCTYPE html></html>',
    '<!ENTITY x "expanded"><html/>',
    '<!-- <!DOCTYPE example> --><html><!DOCTYPE html></html>',
    '<html><![CDATA[<!DOCTYPE example>]]><!ENTITY x "expanded"></html>',
    '<!DOCTYPE html [<!-- <!DOCTYPE example> -->]><html/>',
    '<!DOCTYPE html><?example <!ENTITY decoy "text">?><!DOCTYPE html><html/>',
  ])('keeps rejecting unsafe or misplaced declarations: %s', (source) => {
    expect(() => validateXml(Buffer.from(source))).toThrow('包含 DTD 或实体声明');
  });

  it.each([
    '<html><body><![CDATA[<!DOCTYPE html> and <!ENTITY x "literal">]]></body></html>',
    '<html><body>Visible text<!-- <!DOCTYPE html> and <!ENTITY x "literal"> --></body></html>',
    '<!-- <!DOCTYPE example> --><!DOCTYPE html><html><body>Visible text</body></html>',
    '<?example <!DOCTYPE html> and <!ENTITY x "literal">?><html/>',
  ])('accepts declaration examples in literal XML contexts: %s', (source) => {
    expect(() => validateXml(Buffer.from(source))).not.toThrow();
    expect(() => parseXml(Buffer.from(source))).not.toThrow();
  });

  it('keeps CDATA declaration examples literal without expanding their entities', () => {
    const literal = '<!DOCTYPE html [<!ENTITY x "example">]> &x;';
    expect(xmlText(parseXml(Buffer.from(`<root><![CDATA[${literal}]]></root>`)).root)).toBe(
      literal,
    );
  });

  it('includes the resource path when XML is malformed', () => {
    expect(() =>
      validateXml(Buffer.from('<container><rootfiles>'), 'META-INF/container.xml'),
    ).toThrow('EPUB XML 无效（META-INF/container.xml）');
  });

  it('rejects DTD and entity declarations without expanding entities', () => {
    expect(() =>
      validateXml(
        Buffer.from('<!DOCTYPE container [<!ENTITY x "expanded">]><container>&x;</container>'),
        'container.xml',
      ),
    ).toThrow('包含 DTD 或实体声明');
  });
  it('decodes standard XML text and attribute references exactly once without interpreting markup', () => {
    const parsed = record(
      parseXml(
        Buffer.from(
          '<root label="Tom &amp; Jerry">&lt;safe&gt; &amp;lt; &#x1F4D6; &#65; &quot;</root>',
        ),
      ).root,
    );
    expect(parsed['@_label']).toBe('Tom & Jerry');
    expect(xmlText(parsed)).toBe('<safe> &lt; 📖 A "');
    expect(xmlText(parseXml(Buffer.from('<root><![CDATA[&amp;<safe>]]></root>')).root)).toBe(
      '&amp;<safe>',
    );
  });
  it('still rejects custom and external entities at the parse entry point', () => {
    expect(() => parseXml(Buffer.from('<root>&custom;</root>'))).toThrow('字符引用无效');
    expect(() =>
      parseXml(
        Buffer.from('<!DOCTYPE root [<!ENTITY x SYSTEM "file:///etc/passwd">]><root>&x;</root>'),
      ),
    ).toThrow('包含 DTD 或实体声明');
  });
  it.each([
    '<root><!-- <!DOCTYPE html></root>',
    '<root><![CDATA[<!DOCTYPE html></root>',
    '<root><?example <!DOCTYPE html></root>',
  ])('rejects an unterminated literal XML context: %s', (source) => {
    expect(() => validateXml(Buffer.from(source))).toThrow('EPUB XML 无效');
  });
});
