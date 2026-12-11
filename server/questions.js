// The daily question: one short, warm, open-ended prompt per day for two
// people who already know each other well. Kept in a fixed list here rather
// than generated or fetched, so both sides get the same words on the same day
// with nothing to look up and nothing the client can steer.
//
// None of these names the product, the cover site or anyone. They should read
// the same if the thread is ever shown to a third person.
//
// Order is not meaningful, but the list should only ever be appended to: the
// pick is a function of the date and the list length, so removing or inserting
// entries re-deals every future day (and a day already asked would be asked
// again with different words in any rebuilt view of it).

import { dateKey } from './auth.js'

export const QUESTIONS = [
  'What is a small thing that made you smile this week?',
  'What is something you are looking forward to?',
  'What is a memory that still makes you laugh?',
  'What is the best meal you have ever had, and who was there?',
  'What is one thing you wish you had more time for?',
  'What song has been stuck in your head lately?',
  'What is a place you would go back to in a heartbeat?',
  'What is something you are proud of that you rarely talk about?',
  'What was your favourite thing to do as a kid?',
  'What is a small kindness someone did for you that you still remember?',
  'If you could spend a free day anywhere, where would it be?',
  'What is something you have changed your mind about?',
  'What is a skill you would love to learn?',
  'What does a perfect lazy Sunday look like for you?',
  'What is the best piece of advice you have ever been given?',
  'What is something you are grateful for today?',
  'Which season feels most like you, and why?',
  'What is a book, show or film you could happily revisit forever?',
  'What is a smell that takes you straight back to a moment?',
  'What is a tradition you hope never goes away?',
  'What is the nicest thing someone has said to you recently?',
  'What would you cook for someone you wanted to cheer up?',
  'What is a fear you have gotten over?',
  'What is one thing about your day that nobody would guess?',
  'Who taught you something that you still use every day?',
  'What is a dream you have never said out loud?',
  'What is the most beautiful place you have ever seen?',
  'What is something that always cheers you up?',
  'What is a risk you are glad you took?',
  'What is something small you would like to do more often?',
  'What do you think we will be laughing about a year from now?',
  'What is the best gift you have ever received?',
  'What is a word or phrase you love the sound of?',
  'If you could have dinner with anyone from the past, who would it be?',
  'What is a habit that has made your life better?',
  'What is something you are still figuring out?',
  'What was the best part of your morning?',
  'What would you do with an unexpected free afternoon?',
  'What is a compliment you have never forgotten?',
  'What is something you wish more people knew about you?',
  'What is a movie scene that stayed with you?',
  'What do you miss most about being younger?',
  'What is something you are curious about right now?',
  'What is the kindest thing you have done for yourself lately?',
  'What is a trip you would take if nothing was in the way?',
  'What do you want your next birthday to feel like?',
  'What is something that felt impossible once and now feels normal?',
  'What does home feel like to you?',
  'What is your favourite way to spend a rainy day?',
  'What is something you have been meaning to tell me?',
  'Which of your friends makes you laugh the hardest?',
  'What is a moment this year you would happily live again?',
  'What is the best surprise you have ever had?',
  'What is a food you could eat every day without getting tired of it?',
  'What is something that helps you slow down?',
  'What is one thing you would tell your younger self?',
  'What is a lesson you learned the hard way?',
  'What is a sound that you find calming?',
  'What is a quiet joy you rarely mention?',
  'If today had a theme song, what would it be?',
  'What is something you are hoping for this year?',
  'What is the funniest thing that has happened to you lately?',
  'What is a place from your childhood that you can still picture?',
  'What makes you feel most like yourself?',
  'What is a plan, big or small, that you are excited about?',
  'What is the first thing you would do if you had a week off?',
  'What is something you admire about the way someone close to you lives?',
  'What is a story your family tells again and again?',
]

// "Today" is the same New York calendar day the sign-in code rolls over on, so
// the question changes at the same moment everything else in the app does.
// The index counts whole days since the epoch rather than parsing the date
// into a day-of-year, so consecutive days always differ and the sequence does
// not restart or repeat awkwardly at a year boundary.
export function questionOfTheDay(now = Date.now()) {
  const day = dateKey(now)
  const [y, m, d] = day.split('-').map(Number)
  const n = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
  return { q: QUESTIONS[n % QUESTIONS.length], day }
}
