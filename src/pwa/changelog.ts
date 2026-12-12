/**
 * What's new, written for the player (newest first). Shown under Settings > What's new; the first
 * line of the newest entry is the "Updated" notice. Add an entry when a change is worth telling.
 */
export interface ChangelogEntry {
  date: string;
  items: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: '12 Dec 2026',
    items: [
      'Home now suggests one next step and gives you a tip for this week’s focus. Show details opens your full plan, recent games and progress.',
      'Weaknesses shows one habit to practise, with a position from your own games when available. Open Show details to compare other areas or change your focus.',
    ],
  },
  {
    date: '11 Dec 2026',
    items: [
      'The best move shown in reviews and puzzles is right again. When the phone paused the app in the middle of analysing a move (switching apps, locking the screen), the engine\'s first guess after a split second could be saved as the best move, sometimes one that loses material. Such a search is now done again. Games analysed before are checked once, quietly in the background, the game you open or the puzzle you are on first; a wrong best move is replaced, its puzzle follows, and a puzzle whose move turns out not to be a mistake is taken out.',
      'With the engine open on a puzzle, a clearly better move than the saved answer now corrects the puzzle and the game\'s review, as it already did in reviews. It now works at the depth a phone reaches too.',
      'A different move from the answer is judged against the answer searched the same way, so a good move is no longer turned down because the saved number was a little too hopeful.',
    ],
  },
  {
    date: '25 Nov 2026',
    items: [
      'Promoting a pawn is no longer called brilliant just because the new queen can be taken. Giving it back to trade off pieces only risks the pawn, so it is marked as a good or best move. Your games already analysed are relabelled on their own, without running the analysis again.',
      'Sheets now follow your finger: drag one down by its top to close it, or flick it away. You can catch it half way and push it back up, and it closes the way it opened instead of vanishing. In a review, the coach slides with your finger when you swipe between moves, and the next comment comes in from that side.',
      'Re-analysing all your games starts at once, with Undo, instead of asking "are you sure?". Deleting everything, which can\'t be undone, now asks in the app\'s own sheet and says what will go.',
      'Everything moves to one rhythm: the same few timings for buttons, fades, sheets, pops and pieces, everywhere in the app.',
      'Each colour now means one thing on every screen: green is good or getting better, amber is "look here" (more than typical, slipping, a hint), coral is what went wrong (a loss, a mistake, an error), grey is about typical, and gold is only for achievements. Defending, for example, was coral on Weaknesses and amber in Insights; it is amber on both now. The skill bars have a key, and when a bar is amber the words say so too ("a bit more, though not clearly more than chance yet") instead of "about the same".',
    ],
  },
  {
    date: '24 Nov 2026',
    items: [
      'Right and wrong now feel the same everywhere: in puzzles, when you retry a mistake in a review, in the "what do they threaten?" question and at the end of Play from here. A right move gets a green ✓, a rising sound, a light tick on the phone and a small pop from the coach; a wrong one gets a red ✗, a low sound, a buzz and a shake. A solved puzzle and a won game get their own short tune, a draw a calm note and a loss a soft one. In a longer puzzle each right move on the way is marked too.',
      'Reviews, puzzles and Play from here now share one board screen: the same board size and place, the players above and below the board, the coach speaking under it (beside it on a computer), and the buttons always in the same spot, with the next step as the orange one. On the phone, puzzles open full screen like a review: the filter and Engine are in the top bar, and the back arrow takes you out.',
      'Your games, puzzles and progress are safer: the app now asks your browser to keep them, so they are not cleared when the device runs low on space. Settings > Data shows whether your browser keeps them, with a button to ask again.',
    ],
  },
  {
    date: '16 Nov 2026',
    items: [
      'In a review on a computer, B shows the best move and each further press plays its line on, so you can follow the whole continuation without reaching for the arrows. Shift+B steps back.',
      'The time left for analysing your games is closer to the truth: time the analysis spends waiting (the app in the background on a phone, or the engine busy in a review or puzzle) no longer counts, so a couple of games no longer show "2 h" when they take a minute.',
      'Puzzles you\'ve done stay done: a Lichess puzzle that belongs to two kinds of drill could come back in the second one, and restoring an older backup could bring back puzzles you did after making it. Restoring also keeps the games you\'ve reviewed since.',
      'Safer saving when two things happen at once: loading older months while new games come in, two settings changed in quick succession, picking a focus as the weekly one is updated, and better moves found by the engine during a review now all keep each other\'s changes. "Delete everything" now deletes cleanly as the app restarts, so nothing still running can put old data back.',
    ],
  },
  {
    date: '14 Nov 2026',
    items: [
      'Clearer explanations of your mistakes: a piece that steps aside and opens an attack says so, taking back is called taking back, a win that comes from queening a pawn says that, and losses are in plain words ("you lose a piece"). Your opponent\'s great moves are described from your side ("forks your king and rook"). Your games are re-checked once to pick this up.',
      'A move is only counted as rushed when you played it faster than your usual pace in that game, and the engine\'s own first choice is never marked as an error. This moves some mistakes out of Time management, so your weaknesses and this week\'s focus may change. The comparison with players at your rating uses the same rules.',
      'A puzzle you open the solution for gets a calm card of its own: "The move was", the move, and what comes next. Finishing a set of puzzles ends with the coach, how many you solved first time, and the way back to Home.',
      'Buttons that used to spill onto extra rows on the phone fit again: after a puzzle "Full line", "Why it fails" and "Play it out" share one row; after a retry in a review the two lines sit side by side; your last losses have "Train" and the puzzle count together; and the game summary shows its counts as small badges.',
      'On a computer, press ? on the Train tab or in a game review to see its keyboard shortcuts. The Train tab also has a small keyboard button beside Engine, and the review lists them in its menu.',
      'When you solve a puzzle with a different move that is just as good ("Also good!"), the card now shows the move you played, not the one the engine had in mind.',
      'A lost game\'s "You were +4.9 and let it slip" now shows your real biggest advantage, including one your opponent handed you with a mistake you then missed. It used to count only the positions right after your own moves. More games may now show as thrown ("had +…"), and your games are re-checked once to pick this up.',
    ],
  },
  {
    date: '13 Nov 2026',
    items: [
      'Insights shows its key numbers as large figures in tiles, like Weaknesses: accuracy per game phase, time trouble and rushed errors, and how many winning positions you converted and lost ones you saved.',
      'A game\'s summary has one big button, "Start review", with "Next game" as a link under the others. On the phone, game lists show the result as a word only, without the coloured edge.',
    ],
  },
  {
    date: '11 Nov 2026',
    items: [
      'A new look for the whole app: dark forest green, with orange for the one thing to do next, mint for what you solved and coral for mistakes. There is one look now, so the light theme and its setting are gone. The board has its own green; your other board colours are still in Settings.',
      'The coach speaks in a bubble, Home opens on the move your last game turned on, and solving a puzzle or finishing the day gets a moment of its own.',
      'Weaknesses and your last losses show the positions on boards and your progress as figures, instead of paragraphs of text.',
    ],
  },
  {
    date: '9 Nov 2026',
    items: [
      'Home opens on your last game: the position where it turned, what went wrong (without giving away the better move), and one tap to that moment or to the puzzles from the game. Once you\'ve reviewed it, only its puzzles remain; with those done, Today leads again.',
      'A tidy-up of every screen. Puzzles: "Next puzzle" now sits right under the result, and what a puzzle is about (what it wins, the kind of mistake) shows only once it\'s done, so it no longer gives the answer away.',
      'Review on the phone: the Engine switch moved into the top bar, so the coach sits right under the board, and on short screens the board shrinks a little to keep the coach\'s words above the buttons. Hold Next or Back to run through the moves, and the opening card has a button for "only the key moments".',
      'Review: the engine\'s display options and the "Best moves" switch moved into the ⋯ menu, and the best line is one button ("Best"). On large screens Back and Next stay in one place at the top of the side column.',
      'Weaknesses shows how much more than typical each area costs you ("+8.1% vs typical"), which is what the order is built on. Openings with one or two games say how they went instead of showing a percentage.',
      'One answer to "what should I work on": the Weaknesses page. Insights and your last losses now point to it instead of each naming their own main problem, and the losses page says how its finding relates to your focus. Causes that decided only one loss are listed in a line instead of a bar each.',
      'Large screens: pages share the same widths, the game summary has a bigger board with the graph under it, and Home shows your rating and what your last losses say to work on.',
    ],
  },
  {
    date: '8 Nov 2026',
    items: [
      'More accurate best moves: games are analysed at a modest depth so phones keep up, and now and then a better move only shows deeper. When the engine is open in a review and, searching much deeper, clearly finds a better move than the analysis did, that becomes the recommendation: its explanation and the puzzle follow, and it\'s kept for next time.',
    ],
  },
  {
    date: '7 Nov 2026',
    items: [
      'No more repeated puzzles: every puzzle is done once, solved or missed, and never comes back. To understand rather than memorise: after a miss, the next puzzle is a new position with the same idea. Progress on the Weaknesses page is how often you solve new puzzles first time. Puzzles from your last losses go in game order; the button shows how many are left.',
      'The eval bar and graph now use chess.com\'s scale (measured on its analysis board): an even 11.25% per pawn, full at ±4, so a +5 position looks as won as it is. The first review screen shows the bar beside the final position and the evaluation graph; tap the graph to jump to a move. Play from here has a much bigger board, sized to your window like the review.',
      'Your last 10 losses (on the Weaknesses page): for each loss, the move where it turned and what decided it, then what decided most of them, the patterns behind them (a single blunder, moving fast, letting a win slip, the clock, the same opening) and what to work on first, with puzzles from those games. Losses that aren\'t analysed yet go to the front of the queue.',
      'Clearer explanations, worked out from the board (no AI): what your opponent\'s reply does ("After this, Ng6 attacks your undefended queen"), what the better move would have done ("Bxf6 was better: it takes their knight on f6 and attacks their queen"), and how to punish your opponent\'s mistakes. Your games are updated automatically.',
      '"You\'ve done this before": when a mistake in a game repeats one from your earlier games (the same position, or the same kind of mistake in the two months before), the review says so, links to that game and to practising it. Those puzzles also come first.',
      'Puzzles go further: when a tactic wins material over a few moves, you now play it to the end (up to three of your moves), not just the first move. Any move that keeps the win is accepted.',
      'Spot the threat: in puzzles where your game move ignored a threat, you first tap what your opponent threatens (the piece they\'re after, or mate), then find your move. It trains the habit of checking their last move first. There\'s a set for it in the puzzle filter.',
      'Play from here: play on against the engine (your level, strong or full strength) from any move in a review, from your corrected mistake, from a solved puzzle ("Play it out"), or from where you were winning in a thrown game ("Win it again"). Take-backs, hints, a "converted" ending once you\'re decisively ahead, and afterwards where it slipped.',
      'A new Weaknesses tab: your top three weak areas compared with players at your rating, moments from your games that show them, a way to train each, and whether it\'s getting better. Insights and Openings moved under More, and Home is now just today\'s plan, your focus and your recent games.',
    ],
  },
  {
    date: '6 Nov 2026',
    items: [
      'Polish: bigger step buttons in lines, your card marked "You" in the game summary, games open in a new tab from the list (desktop), and clearer labels ("125 to analyse", "had +4.6", what the focus percentage means).',
      'Puzzles: a solved puzzle now rests for 2–7 days the first time (longer each time after), and the focus drill no longer repeats ones you just solved. Puzzles from your recent games come first.',
    ],
  },
  {
    date: '5 Nov 2026',
    items: [
      'A stronger live engine: it uses several processor cores where your browser allows it, so its lines are more reliable for the same wait. Puzzle and retry answers are checked more accurately and never take more than a moment.',
    ],
  },
  {
    date: '4 Nov 2026',
    items: [
      'New move-rating badges: bold drawn symbols (!!, !, ?!, ?, ??) with a little depth, the same on every phone.',
      'Retrying your mistakes in a review: "See the full line" and "What … allowed" afterwards, as on puzzles, stepping through with the arrows.',
      'Captures look smoother: the taken piece fades as the capturing piece arrives, and stepping back with the arrows brings it back straight away.',
      'Opening a game from a puzzle: "Back to puzzle" takes you back to the same puzzle, exactly where you left it.',
      'Puzzles that matter more: small positional ones (no material or mate at stake) are left out of daily practice, the biggest come first, and each puzzle shows the material at stake ("Worth a rook"). Settings can add the small ones back.',
      'Opening "See the full line" or "What it allowed" keeps the whole board in view.',
      'Puzzles look tidier: the Engine switch sits at the top, next to the filter, and the material rows only appear once something has been captured.',
      'Puzzles: the solved and missed counters are gone. "See the full line" and "What it allowed" now sit right under the result.',
      'Phones: the step buttons sit right under the board in puzzle lines and with the engine, so the board stays in view.',
    ],
  },
  {
    date: '3 Nov 2026',
    items: [
      'Material like chess.com: captured pieces and the lead next to each player, on every board.',
      'A wrong puzzle move now shows in red for a moment and is then taken back.',
      'Hints in two steps: first what to look for, then the piece to move.',
      'AI coach (with your own free Groq key): Coach\'s view on Insights, a weekly note on Home, and questions about your games.',
      'Reviews: hide the best moves to look for them yourself first.',
      'Arrow keys step through moves everywhere on desktop.',
      'Pieces drag like on chess.com.',
      'Faster: an unanalysed game you open is analysed first, with all engines helping.',
    ],
  },
];
