-- Magic 8-Ball: ask a question out loud, then shake the watch (or tap) for an answer, which Neddy also says.
local answers = { "Yes!", "No way", "Ask again", "Maybe", "Definitely", "Not today", "Looks good", "Doubt it" }
local answer = nil
local thinking = false

local function draw()
  w.clear(w.BLACK)
  w.circle(w.cx, w.cy - 10, 150, w.rgb(28, 28, 36))        -- the ball
  w.circle(w.cx, w.cy - 10, 86, w.accent)                  -- its window
  if thinking then
    w.text("...", w.cx, w.cy - 40, { size = "title", colour = w.ink(w.accent) })
  elseif answer then
    -- Centred in the window, on one line when it fits well inside (130 of the window's 172), else on two.
    local tw = w.measure(answer, { size = "title" })
    if tw <= 130 then
      w.text(answer, w.cx, w.cy - 10, { size = "title", colour = w.ink(w.accent), valign = "middle" })
    else
      w.wrap(answer, w.cx - 65, w.cy - 10, 130, { size = "title", colour = w.ink(w.accent), lines = 2, valign = "middle" })
    end
  else
    w.text("8", w.cx, w.cy - 52, { size = "big", colour = w.ink(w.accent) })
  end
  w.text(answer and "Shake for another" or "Ask, then shake me", w.cx, w.cy + 150, { size = "mid", colour = w.GREY })
end

local function ask()
  if thinking then return end
  thinking = true
  draw()
  w.play("magic")
  w.after(800, function()
    thinking = false
    answer = w.pick(answers)
    draw()
    w.say(answer)
  end)
end

function on_start() draw() end
function on_tap() ask() end
function on_shake() ask() end
