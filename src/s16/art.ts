import wide from './wide.png'
import event from './event.png'
import sponsor from './sponsor.png'
import opening from './opening.png'
import lookback from './lookback.png'
import upward from './upward.png'
import rally from './rally.png'
import ending from './ending.png'

const posters = { 破界: opening, 回望: lookback, 仰望: upward, 集结: rally, 远行: ending }

export const printArt = {
  wide,
  event,
  sponsor,
  poster: (name: keyof typeof posters) => posters[name],
}
