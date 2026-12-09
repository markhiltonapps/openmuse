-- Whoopee Cushion: tap the cushion for a different toot each time; shake the watch for a big one.
local toots = 0
local kinds = { "blast", "rip", "squeak", "mix" }

local function draw(squashed)
  w.clear(w.BLACK)
  local cy = w.cy + 16
  local r = squashed and 112 or 128
  w.rect(w.cx - 20, cy - r - 34, 40, 46, w.mix(w.accent, w.BLACK, 0.25), 12)   -- the nozzle
  w.circle(w.cx, cy, r, w.accent)                                                 -- the cushion
  w.circle(w.cx - math.floor(r * 0.34), cy - math.floor(r * 0.36), math.floor(r * 0.19), w.mix(w.accent, w.WHITE, 0.4))   -- a shine (it squashes too)
  w.text(squashed and "PFFT!" or "TAP ME", w.cx, cy - 20, { size = "title", colour = w.ink(w.accent) })
  local label = toots == 1 and "1 toot" or (toots .. " toots")
  w.text(label, w.cx, cy + 128 + 14, { size = "mid", colour = w.GREY })   -- just under the cushion
end

function on_start()
  toots = w.load("toots", 0)
  draw(false)
end

function on_down() draw(true) end

function on_up()
  toots = toots + 1
  w.save("toots", toots)
  w.play("fart", { kind = w.pick(kinds), wet = math.random(), pitch = 0.8 + math.random() * 0.5 })
  draw(false)
end

function on_shake()
  toots = toots + 1
  w.save("toots", toots)
  w.play("fart", { kind = "rip", wet = 0.9, length = 1.4 })
  draw(false)
  w.confetti()
end
