import type { Course } from './types';

const normalize=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function suggestDestination(names:string[], courses:Course[]) {
  if(!names.length)return;
  const guesses=names.map(name=>{
    const text=' '+normalize(name.replace(/\.pdf$/i,''))+' ';
    const available=courses.filter(c=>!c.archived);
    const codes=available.filter(c=>{
      const code=normalize(c.code).replace(/([a-z])(\d)/g,'$1 $2').split(' ');
      return code.join('').length>=3&&new RegExp(' '+code.join(' *')+' ').test(text);
    });
    const matches=codes.length?codes:available.filter(c=>{
      const title=normalize(c.title);
      return title.length>=6&&text.includes(' '+title+' ');
    });
    if(matches.length!==1)return;
    const course=matches[0];
    const weeks=new Set([...text.matchAll(/\b(?:week|wk|w|woche|uge|semaine)\s*0*(\d{1,2})\b/g)].map(m=>Number(m[1])));
    const [week]=weeks;
    return {course,week:weeks.size===1&&week>0&&week<=course.week_count?week:0};
  });
  const first=guesses[0];
  if(!first||!guesses.every(g=>g?.course.id===first.course.id))return;
  return {course:first.course,week:guesses.every(g=>g?.week===first.week)?first.week:0};
}
