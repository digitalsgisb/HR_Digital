// The employee ID box with name suggestions, shared by the attendance check-in
// and the evaluation QR pages. The server side is participantsByIdPrefix.
const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]!);

/** `doneKey` names the match flag (checkedIn / submitted) shown as a tag with `doneLabel`. */
export const idLookupField = ({ lookup, doneKey, doneLabel, doneText }: { lookup: string; doneKey: string; doneLabel: string; doneText: string }) =>
  `<div class="id-lookup"><label for="employeeId">Employee ID</label><div class="id-field"><input id="employeeId" name="employeeId" type="text" required maxlength="100" autocomplete="off" spellcheck="false" placeholder="For example, 5000928" autocapitalize="characters" inputmode="text" role="combobox" data-lookup="${esc(lookup)}" data-done-key="${esc(doneKey)}" data-done-label="${esc(doneLabel)}" data-done-text="${esc(doneText)}" aria-autocomplete="list" aria-expanded="false" aria-controls="id-suggestions" aria-describedby="id-hint"><ul id="id-suggestions" class="id-suggestions" role="listbox" aria-label="People on this training" hidden></ul></div><p id="id-hint" class="id-hint" aria-live="polite">Type at least 3 characters and pick your name from the list.</p></div>`;

/** Runs on pages whose script declares `form`; fills form.elements.name from the picked suggestion. */
export const idLookupClient = String.raw`(()=>{
  const idInput=form&&form.elements.employeeId, nameInput=form&&form.elements.name;
  const list=document.querySelector('#id-suggestions'), hint=document.querySelector('#id-hint');
  if(!idInput||typeof idInput.addEventListener!=='function'||!list||!hint) return;
  const idleHint=hint.textContent; let timer=0, seq=0, options=[], active=-1;
  const norm=value=>value.trim().toUpperCase();
  const setHint=(text,state)=>{hint.textContent=text; if(state) hint.dataset.state=state; else delete hint.dataset.state;};
  const still=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  let closing=0;
  const close=()=>{
    options=[]; active=-1; idInput.setAttribute('aria-expanded','false'); idInput.removeAttribute('aria-activedescendant');
    if(list.hidden) return;
    const finish=()=>{list.hidden=true; list.replaceChildren(); delete list.dataset.motion;};
    if(still()){finish(); return;}
    list.dataset.motion='closing'; clearTimeout(closing); closing=setTimeout(finish,140);
  };
  const fillName=(match,announce)=>{
    if(!nameInput.value.trim()||nameInput.dataset.auto==='1'){nameInput.value=match.name; nameInput.dataset.auto='1';}
    setHint(match[idInput.dataset.doneKey]?announce+' '+idInput.dataset.doneText:announce,'found');
  };
  const choose=index=>{const match=options[index]; if(!match) return; idInput.value=match.employeeId; close(); fillName(match,'Name filled in from HR records.'); form.elements.confirmed.focus();};
  const highlight=index=>{
    active=index; [...list.children].forEach((item,i)=>item.setAttribute('aria-selected',String(i===index)));
    if(index>=0){idInput.setAttribute('aria-activedescendant','id-option-'+index); list.children[index].scrollIntoView({block:'nearest'});} else idInput.removeAttribute('aria-activedescendant');
  };
  const render=matches=>{
    const opening=list.hidden||list.dataset.motion==='closing';
    clearTimeout(closing); if(opening&&matches.length) list.dataset.motion='opening'; else delete list.dataset.motion;
    options=matches; list.replaceChildren(...matches.map((match,index)=>{
      const item=document.createElement('li'); item.id='id-option-'+index; item.setAttribute('role','option'); item.setAttribute('aria-selected','false');
      const id=document.createElement('span'); id.className='id-suggestion-id'; id.textContent=match.employeeId;
      const name=document.createElement('span'); name.className='id-suggestion-name'; name.textContent=match.name;
      item.append(id,name);
      if(match[idInput.dataset.doneKey]){const done=document.createElement('span'); done.className='id-suggestion-done'; done.textContent=idInput.dataset.doneLabel; item.append(done);}
      item.addEventListener('mousedown',event=>event.preventDefault());
      item.style.setProperty('--i',String(index));
      item.addEventListener('click',()=>choose(index));
      return item;
    }));
    list.hidden=!matches.length; idInput.setAttribute('aria-expanded',String(!!matches.length)); active=-1;
  };
  const lookup=async()=>{
    const query=idInput.value.trim(), mine=++seq;
    if(query.length<3){close(); setHint(idleHint); return;}
    try{
      const response=await fetch(idInput.dataset.lookup+'?employeeId='+encodeURIComponent(query),{credentials:'omit'});
      const data=await response.json(); if(mine!==seq) return;
      if(!response.ok){close(); setHint(data.message||idleHint); return;}
      const exact=data.matches.find(match=>norm(match.employeeId)===norm(query));
      if(exact&&data.matches.length===1){close(); fillName(exact,'Found you on this training\u2019s list.'); return;}
      render(data.matches);
      if(exact) fillName(exact,'Found you on this training\u2019s list.');
      else if(data.matches.length) setHint(data.matches.length===1?'1 person on this training matches. Pick your name.':data.matches.length+' people on this training match. Pick your name.');
      else setHint('No one on this training has that employee ID. Check the number or contact HR.','missing');
    }catch{ if(mine===seq) setHint(idleHint); }
  };
  idInput.addEventListener('input',()=>{
    if(nameInput.dataset.auto==='1'){nameInput.value=''; delete nameInput.dataset.auto;}
    clearTimeout(timer); timer=setTimeout(lookup,250);
  });
  idInput.addEventListener('keydown',event=>{
    if(list.hidden) return;
    if(event.key==='ArrowDown'){event.preventDefault(); highlight((active+1)%options.length);}
    else if(event.key==='ArrowUp'){event.preventDefault(); highlight(active<=0?options.length-1:active-1);}
    else if(event.key==='Enter'&&active>=0){event.preventDefault(); choose(active);}
    else if(event.key==='Escape'){close();}
  });
  idInput.addEventListener('blur',()=>setTimeout(close,120));
  idInput.addEventListener('focus',()=>{ if(idInput.value.trim().length>=3&&!options.length) lookup(); });
  nameInput.addEventListener('input',()=>{delete nameInput.dataset.auto;});
})();`;
