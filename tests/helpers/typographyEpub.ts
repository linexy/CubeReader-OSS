import { unzipSync, zipSync, strToU8, strFromU8, type Zippable } from 'fflate';
import { makeEpub } from './epub';

export function makeTypographyEpub(font: Uint8Array, license: string): Uint8Array {
  const files = unzipSync(
    makeEpub({
      title: '山间来信 · 排版与批注书样',
      body: `<p id="anchor">晨光落在纸页上，阅读的位置应该留下。An anchored sentence stays here.</p>
      <p>跨节点文字：你好 <em>世界</em> 😀</p>
      <p><ruby>山<rt>shān</rt></ruby>与<ruby>水<rt>shuǐ</rt></ruby>，保留原文的注音。</p>
      <table><thead><tr><th>时刻</th><th>地点</th></tr></thead><tbody><tr><td>清晨</td><td>河岸</td></tr><tr><td>黄昏</td><td>山路</td></tr></tbody></table>
      <pre><code>const page = 1;\n  keepIndent(page);</code></pre>
      <p><a href="second.xhtml#footnote">查看脚注</a></p>
      <img src="cover.png" alt="测试图片" width="120" height="180"/>
      ${Array.from({ length: 100 }, (_, index) => `<p>长章节第 ${index + 1} 段。清晨的山路很安静，我们停在树下，记下风经过纸页的声音。字号、字体和页边距可以改变，这句话仍属于同一个位置。</p>`).join('')}`,
    }),
  );
  files['OPS/package.opf'] = strToU8(
    strFromU8(files['OPS/package.opf']!)
      .replace(
        '</manifest>',
        '<item id="second" href="second.xhtml" media-type="application/xhtml+xml"/><item id="font" href="fonts/PublisherSerif.woff2" media-type="font/woff2"/><item id="font-license" href="fonts/OFL.txt" media-type="text/plain"/></manifest>',
      )
      .replace('</spine>', '<itemref idref="second"/></spine>'),
  );
  files['OPS/chapter.xhtml'] = strToU8(
    strFromU8(files['OPS/chapter.xhtml']!).replace(
      '</head>',
      `<style>@font-face { font-family: 'Publisher Serif'; src: url('fonts/PublisherSerif.woff2') format('woff2'); } p { font-family: 'Publisher Serif', serif; line-height: 1.5; margin-block: 1em; text-indent: 0; } table { border-collapse: collapse; } td, th { border: 1px solid #888; padding: 8px; } pre { white-space: pre; font-family: monospace; } h1 { font-size: 1.5em; }</style></head>`,
    ),
  );
  files['OPS/second.xhtml'] = strToU8(
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title></head><body><h1>第二章</h1><p id="footnote">脚注内容。冬日的河岸很安静。</p><a href="chapter.xhtml#anchor">回到晨光</a></body></html>',
  );
  files['OPS/nav.xhtml'] = strToU8(
    strFromU8(files['OPS/nav.xhtml']!).replace(
      '</ol>',
      '<li><a href="second.xhtml">第二章</a><ol><li><a href="second.xhtml#footnote">脚注</a></li></ol></li></ol>',
    ),
  );
  files['OPS/fonts/PublisherSerif.woff2'] = new Uint8Array(font);
  files['OPS/fonts/OFL.txt'] = strToU8(license);
  const contents: Zippable = {};
  for (const [name, data] of Object.entries(files))
    contents[name] = [
      data,
      { mtime: new Date('2020-01-01T00:00:00Z'), level: name === 'mimetype' ? 0 : 6 },
    ];
  return zipSync(contents);
}
