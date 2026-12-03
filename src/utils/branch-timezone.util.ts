export interface BranchClock {
  date: string;
  time: string;
}

/** Read the calendar date and wall-clock time for an instant in a branch timezone. */
export const getBranchLocalClock = (instant: Date, timezone: string): BranchClock => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(instant);
  const value = (type: string) => parts.find(part => part.type === type)?.value || '';
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    time: `${value('hour')}:${value('minute')}`
  };
};
