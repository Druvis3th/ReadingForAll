export function art(v:number){
 let lines=''
 for(let j=0;j<48;j++){
 const t=j/47
 let d=[
 `M-10 ${186+88*t} Q45 ${113+150*t} 105 ${195+52*t} T225 ${148+120*t}`,
 `M${15+86*t} 270V204a${87-86*t} ${87-86*t} 0 0 1 ${174-172*t} 0V270`,
 `M100 ${112+t*1.4}a76 68 ${t*180} 1 0 .1 0`,
 `M-5 ${235+t*69}h37v-24h37v-24h37v-24h37v-24h37v-24h37`,
 `M-15 ${110+135*t} C65 ${136+175*t} 130 ${290-185*t} 225 ${183+80*t}`
 ][v]
 lines+=v===2?`<ellipse cx="104" cy="188" rx="76" ry="28" transform="rotate(${180*t} 104 188)"/>`:`<path d="${d}"/>`
 }
 return `<svg viewBox="0 0 200 253" fill="none" stroke="currentColor" stroke-width=".65" opacity=".76">${v===0?'<circle cx="144" cy="136" r="23" fill="currentColor"/>':''}${lines}</svg>`
}
