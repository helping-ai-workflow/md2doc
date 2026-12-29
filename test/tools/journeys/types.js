'use strict';
// The block types the journeys go through: name -> [Markdown, text or index to
// find the block by in '# D', 'Alpha.', <block>, 'Omega.'], and the files they need.
const F = '\x60\x60\x60';
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAIAAAAlV+npAAAAUklEQVR42u3QMQ0AAAgDsPk3jQZ+niZVkCZwUwqykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQvZWgZ5AAFkGK3nAAAAAElFTkSuQmCC','base64');
const DRAWIO='<mxfile><diagram name="P1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="BOX" style="rounded=0;" vertex="1" parent="1"><mxGeometry x="10" y="10" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';
// name: [md, how to find it]
exports.T={
 heading:['## Head Xx','Head Xx'], para:['Para Xx.','Para Xx.'], para2:['Para Xx  \nline two.','Para Xx'],
 ul:['- item Xx','item Xx'], ol:['1. item Xx','item Xx'], task:['- [ ] item Xx','item Xx'],
 table:['| Xx | B |\n|---|---|\n| 1 | 2 |','Xx'],
 code:[F+'verilog\nassign Xx = 1;\n'+F,'Xx'], quote:['> quote Xx','quote Xx'], callout:['> [!NOTE]\n> call Xx','call Xx'],
 hr:['---',2], img:['![](a.png)',2], imgt:['![](a.png "圖 1：Xx")',2], drawio:['![](a.drawio)',2],
 math:['$$\nXx^2\n$$',2], mermaid:[F+'mermaid\ngraph TD\n  A[Xx] --> B\n'+F,2], dot:[F+'dot\ndigraph { Xx -> b }\n'+F,2],
 wave:[F+"wavedrom\n{ signal: [{ name: 'Xx', wave: 'p...' }] }\n"+F,2],
 reg:[F+"wavedrom\n{ reg: [{bits: 8, name: 'Xx'}, {bits: 24}] }\n"+F,2],
 html:['<details>\n<summary>Xx</summary>\n\nbody\n\n</details>',2], fn:['[^n]: note Xx','note Xx'],
 blank:['',2],
};
exports.assets={'a.png':PNG,'a.drawio':DRAWIO};
