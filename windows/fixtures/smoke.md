# md2doc Windows smoke

Inline math $E = mc^2$ and an image:

![dot](dot.png)

```mermaid
graph LR
  A --> B
```

```dot
digraph G { a -> b }
```

```wavedrom
{ "signal": [ { "name": "clk", "wave": "p..." } ] }
```

![diagram](single.drawio)

Display math:

$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$

```verilog
module top(input clk, output reg q);
  always @(posedge clk) q <= ~q;
endmodule
```

```python
def f(x):
    return x * 2  # doubled
```

| Signal | Width | Notes |
|---|---|---|
| `pmac_tx_tvalidchk` | 1 | valid check |
| data | 64 | payload |
