-- Math Quiz: what's a + b? Tap the right answer. Keeps the best score.
local a, b, right = 0, 0, 0
local score, best = 0, 0
local choices = {}

local function newQuestion()
  a, b = math.random(1, 10), math.random(1, 10)
  right = a + b
  choices = { right, right + math.random(1, 3), right - math.random(1, 3) }
  for i = #choices, 2, -1 do
    local j = math.random(1, i)
    choices[i], choices[j] = choices[j], choices[i]
  end
end

local function draw()
  w.clear(w.BLACK)
  -- One block in the middle of the screen: the score, the sum, then the answers in a row as wide as the screen allows there.
  local top = w.cy - 128
  w.text("Score " .. score .. "   Best " .. best, w.cx, top, { size = "mid", colour = w.GREY })
  w.text(a .. " + " .. b, w.cx, top + 40, { size = "big", colour = w.WHITE })
  -- (w.safe is the box that's safe everywhere; a row this close to the middle may use more of the round screen's width.)
  local rowW = w.round and 340 or w.safe.w
  local gap = 14
  local bw = math.floor((rowW - 2 * gap) / 3)
  local x0 = w.cx - math.floor((3 * bw + 2 * gap) / 2)
  for i, c in ipairs(choices) do
    w.button(tostring(i), x0 + (i - 1) * (bw + gap), top + 148, bw, 100, tostring(c), { size = "title" })
  end
end

function on_start()
  best = w.load("best", 0)
  newQuestion()
  draw()
end

function on_tap(x, y, id)
  if not id then return end
  if choices[tonumber(id)] == right then
    score = score + 1
    if score > best then best = score; w.save("best", best) end
    w.play("correct")
    if score % 5 == 0 then w.confetti(); w.play("tada") end
  else
    score = 0
    w.play("wrong")
  end
  newQuestion()
  draw()
end
