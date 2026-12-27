import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import InstagramConnect from '@/pages/InstagramConnect';
import { loginRequest } from './login';
import { rememberBrowserAuthorization, rememberPendingAuthorization } from './browser-authorization';
vi.mock('./login',()=>({loginRequest:vi.fn()}));
const verifier='a'.repeat(64), nonce='b'.repeat(64);
beforeEach(()=>{vi.resetAllMocks();sessionStorage.clear();localStorage.clear();window.history.replaceState(null,'','/instagram/conectar');});
afterEach(cleanup);
function callback(state='state1') { window.location.hash='code=secret-code&state='+state;sessionStorage.setItem('ig-login:'+state,verifier); }
describe('Instagram authorization return',()=>{
 it('shows manager and bound account before starting authorization',async()=>{
 window.location.hash='invite=test';vi.mocked(loginRequest).mockResolvedValue({manager:'manager@example.com',expected_username:'expected.user'});
 render(<InstagramConnect/>);
 expect(await screen.findByText('manager@example.com')).toBeInTheDocument();
 expect(screen.getByText('@expected.user')).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Autorizar no Instagram'})).toBeInTheDocument();
 expect(loginRequest).toHaveBeenCalledTimes(1);expect(loginRequest).toHaveBeenCalledWith('invite_info',{invite:'test'});
 expect(window.location.hash).toBe('');
 });
 it('does not exchange a callback without the browser verifier',async()=>{
 window.location.hash='code=secret-code&state=state1';render(<InstagramConnect/>);
 expect(await screen.findByRole('alert')).toHaveTextContent('navegador em que você o abriu');
 expect(screen.getByRole('link',{name:'Voltar e gerar um novo link'})).toHaveAttribute('href',new URL('/avanca/instagram','https://avança.online').href);
 expect(loginRequest).not.toHaveBeenCalled();expect(window.location.hash).toBe('');
 });
 it('clears proof only after successful completion and never stores callback code',async()=>{
 callback();vi.mocked(loginRequest).mockResolvedValue({username:'client'});
 render(<InstagramConnect/>);expect(await screen.findByText('@client conectado!')).toBeInTheDocument();
 expect(screen.queryByText(/pasta obrigat/i)).not.toBeInTheDocument();
  const backLink=screen.getByRole('link',{name:'Voltar à Avança'});
  expect(backLink).toHaveAttribute('href',new URL('/avanca/instagram','https://avança.online').href);
  let preventedByComponent=true;
  window.addEventListener('click',e=>{preventedByComponent=e.defaultPrevented;e.preventDefault();},{once:true});
  fireEvent.click(backLink);
  expect(preventedByComponent).toBe(false);
 expect(loginRequest).toHaveBeenCalledWith('finish',{code:'secret-code',state:'state1',verifier,allow_selection:true});
 expect(sessionStorage.getItem('ig-login:state1')).toBeNull();expect(localStorage.getItem('ig-login:state1')).toBeNull();expect(sessionStorage.getItem('ig-authorization-pending')).toBeNull();expect(window.location.hash).toBe('');
 });
 it('handles denial without exchange',async()=>{
 window.location.hash='error=authorization_denied';render(<InstagramConnect/>);await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('cancelada'));expect(loginRequest).not.toHaveBeenCalled();
 });
 it('recovers a completed result after an ambiguous finish timeout without replaying the code',async()=>{
 callback();vi.mocked(loginRequest).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({status:'completed',result:{username:'expected.user'}});
 render(<InstagramConnect/>);expect(await screen.findByText('@expected.user conectado!')).toBeInTheDocument();
 expect(loginRequest).toHaveBeenNthCalledWith(2,'recovery_status',{state:'state1',verifier});expect(loginRequest).toHaveBeenCalledTimes(2);
 });
 it('retains proof and offers status retry during uncertain processing; reload uses status only',async()=>{
 callback();vi.mocked(loginRequest).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({status:'processing'});
 const first=render(<InstagramConnect/>);expect(await screen.findByRole('button',{name:'Verificar resultado'})).toBeInTheDocument();
 expect(sessionStorage.getItem('ig-login:state1')).not.toBeNull();
 expect(JSON.stringify({...sessionStorage,...localStorage})).not.toContain('secret-code');
 first.unmount();vi.mocked(loginRequest).mockReset();vi.mocked(loginRequest).mockResolvedValueOnce({status:'completed',result:{username:'client'}});
 render(<InstagramConnect/>);expect(await screen.findByText('@client conectado!')).toBeInTheDocument();
 expect(loginRequest).toHaveBeenCalledExactlyOnceWith('recovery_status',{state:'state1',verifier});
 });
 it('requires fresh authorization after lost callback before exchange',async()=>{
 const proof=rememberBrowserAuthorization('state1',verifier);rememberPendingAuthorization(proof);
 vi.mocked(loginRequest).mockResolvedValue({status:'pending'});render(<InstagramConnect/>);
 expect(await screen.findByRole('alert')).toHaveTextContent('código anterior não será reenviado');expect(loginRequest).toHaveBeenCalledExactlyOnceWith('recovery_status',{state:'state1',verifier});
 expect(sessionStorage.getItem('ig-authorization-pending')).toBeNull();
 });
 it('closes the mini OAuth popup window automatically on Voltar à Avança instead of opening a duplicate site session',async()=>{
 window.location.hash='code=secret-code&state=popup-state';
 rememberBrowserAuthorization('popup-state',verifier,undefined,true);
 vi.mocked(loginRequest).mockResolvedValue({username:'yybiancarrosiy1'});
 const closeSpy=vi.spyOn(window,'close').mockImplementation(()=>{});
 try {
  render(<InstagramConnect/>);
  expect(await screen.findByText('@yybiancarrosiy1 conectado!')).toBeInTheDocument();
  const backLink=screen.getByRole('link',{name:'Voltar à Avança'});
  let prevented=false;
  window.addEventListener('click',e=>{prevented=e.defaultPrevented;},{once:true});
  fireEvent.click(backLink);
  expect(prevented).toBe(true);
  expect(closeSpy).toHaveBeenCalledTimes(1);
 } finally {
  closeSpy.mockRestore();
 }
 });
});
describe('Profile chooser after Meta authorization',()=>{
 const accounts=[{id:'17841425197247961',username:'expected.user'},{id:'17841425197247962',username:'another.user'}];
 beforeEach(()=>{callback('state');vi.mocked(loginRequest).mockResolvedValueOnce({selection:nonce,accounts});});
 it('requires explicit choice, retains proof until save and sends only the chosen ID',async()=>{
  vi.mocked(loginRequest).mockResolvedValueOnce({username:'expected.user'});render(<InstagramConnect/>);
  const button=await screen.findByRole('button',{name:'Conectar perfil escolhido'});
  expect(button).toBeDisabled();expect(screen.getAllByRole('checkbox').every(r=>!(r as HTMLInputElement).checked)).toBe(true);
  expect(sessionStorage.getItem('ig-login:state')).not.toBeNull();
  fireEvent.click(screen.getByRole('checkbox',{name:'@expected.user'}));fireEvent.click(button);
  expect(await screen.findByText('@expected.user conectado!')).toBeInTheDocument();
  expect(loginRequest).toHaveBeenLastCalledWith('select_account',{selection:nonce,verifier,account_id:'17841425197247961'});
  expect(loginRequest).toHaveBeenCalledTimes(2);expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();expect(sessionStorage.length).toBe(0);
 });
 it('queries selection result after an uncertain save instead of repeating selection',async()=>{
  vi.mocked(loginRequest).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({status:'completed',result:{username:'expected.user'}});
  render(<InstagramConnect/>);fireEvent.click(await screen.findByRole('checkbox',{name:'@expected.user'}));fireEvent.click(screen.getByRole('button',{name:'Conectar perfil escolhido'}));
  expect(await screen.findByText('@expected.user conectado!')).toBeInTheDocument();
  expect(loginRequest).toHaveBeenLastCalledWith('recovery_status',{selection:nonce,verifier});expect(loginRequest).toHaveBeenCalledTimes(3);
 });
 it('shows server identity mismatch and requires a fresh link when status is terminal',async()=>{
  vi.mocked(loginRequest).mockRejectedValueOnce(new Error('A conta autorizada não corresponde ao Instagram esperado.')).mockResolvedValueOnce({status:'restart_required'});
  render(<InstagramConnect/>);fireEvent.click(await screen.findByRole('checkbox',{name:'@another.user'}));fireEvent.click(screen.getByRole('button',{name:'Conectar perfil escolhido'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('não corresponde');expect(screen.getByRole('link',{name:'Voltar e gerar um novo link'})).toBeInTheDocument();expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
 });
});
describe('Connecting several accounts with one authorization',()=>{
 const accounts=[{id:'10001',username:'antiga',connected:true},{id:'10002',username:'nova.a'},{id:'10003',username:'nova.b'},{id:'10004',username:'nova.c'}];
 const connects=()=>vi.mocked(loginRequest).mock.calls.filter(([action])=>action==='connect_account').map(([,values])=>values);
 function answer(connect:(id:string)=>unknown) {
  vi.mocked(loginRequest).mockImplementation(async(action,values)=>{
   if(action==='finish')return {selection:nonce,accounts,folders:['Loja']} as never;
   if(action==='connect_account')return await connect(String(values?.account_id)) as never;
   return {ok:true} as never;
  });
 }
 it('connects every new account, one request each, and leaves the ones already connected alone',async()=>{
  callback('many');answer(async()=>({ok:true}));render(<InstagramConnect/>);
  fireEvent.click(await screen.findByRole('checkbox',{name:'Marcar todas as novas (3)'}));
  expect(screen.getByRole('checkbox',{name:'@antiga'})).not.toBeChecked();
  fireEvent.change(screen.getByLabelText('Colocar na pasta (opcional)'),{target:{value:'Loja'}});
  fireEvent.click(screen.getByRole('button',{name:'Conectar 3 contas'}));
  expect(await screen.findByText('3 contas conectadas!')).toBeInTheDocument();
  expect(connects()).toEqual(['10002','10003','10004'].map(account_id=>({selection:nonce,verifier,account_id,folder:'Loja'})));
  expect(loginRequest).toHaveBeenLastCalledWith('finish_selection',{selection:nonce,verifier});
  expect(loginRequest).not.toHaveBeenCalledWith('select_account',expect.anything());
  expect(sessionStorage.length).toBe(0);expect(localStorage.length).toBe(0);
 });
 it('keeps what was connected, tells why the others were not and retries only those',async()=>{
  let refuse=true;callback('partial');
  answer(async id=>{if(id==='10003'&&refuse)throw new Error('Este perfil já pertence a outro usuário.');return {ok:true};});
  render(<InstagramConnect/>);fireEvent.click(await screen.findByRole('checkbox',{name:'Marcar todas as novas (3)'}));
  fireEvent.click(screen.getByRole('button',{name:'Conectar 3 contas'}));
  const alert=await screen.findByRole('alert');
  expect(alert).toHaveTextContent('2 conectada(s), 1 não');expect(alert).toHaveTextContent('@nova.b: Este perfil já pertence a outro usuário.');
  expect(loginRequest).not.toHaveBeenCalledWith('finish_selection',expect.anything());
  refuse=false;fireEvent.click(screen.getByRole('button',{name:'Tentar de novo'}));
  expect(await screen.findByText('3 contas conectadas!')).toBeInTheDocument();
  expect(connects().map(values=>values?.account_id)).toEqual(['10002','10003','10004','10003']);
 });
 it('can finish with only part of the accounts connected',async()=>{
  callback('stop');answer(async id=>{if(id==='10004')throw new Error('Limite.');return {ok:true};});
  render(<InstagramConnect/>);fireEvent.click(await screen.findByRole('checkbox',{name:'Marcar todas as novas (3)'}));
  fireEvent.click(screen.getByRole('button',{name:'Conectar 3 contas'}));
  fireEvent.click(await screen.findByRole('button',{name:'Concluir'}));
  expect(await screen.findByText('2 contas conectadas!')).toBeInTheDocument();
 });
});
describe('Post-connection folder organization',()=>{
 it('lists existing folders returned by backend and saves the chosen folder via assign_folder',async()=>{
  callback('state-folder');
  vi.mocked(loginRequest)
   .mockResolvedValueOnce({username:'nova_conta',account_id:'acc-1',folder:'',folders:['Clientes','Fitness']})
   .mockResolvedValueOnce({ok:true,account_id:'acc-1',username:'nova_conta',folder:'Clientes',folders:['Clientes','Fitness']});
  render(<InstagramConnect/>);
  expect(await screen.findByText('@nova_conta conectado!')).toBeInTheDocument();
  const select=screen.getByLabelText('Pasta para a conta conectada') as HTMLSelectElement;
  expect(select.value).toBe('');
  const saveButton=screen.getByRole('button',{name:'Salvar pasta'});
  expect(saveButton).toBeDisabled();
  fireEvent.change(select,{target:{value:'Clientes'}});
  expect(saveButton).toBeEnabled();
  fireEvent.click(saveButton);
  expect(await screen.findByText('Conta organizada na pasta "Clientes".')).toBeInTheDocument();
  expect(loginRequest).toHaveBeenLastCalledWith('assign_folder',{state:'state-folder',verifier,folder:'Clientes'});
  expect(screen.getByRole('link',{name:'Voltar à Avança'})).toBeInTheDocument();
 });
 it('prefills the current folder on reconnection and auto-saves when clicking return in popup mode',async()=>{
  window.location.hash='code=secret-code&state=popup-folder';
  rememberBrowserAuthorization('popup-folder',verifier,undefined,true);
  vi.mocked(loginRequest)
   .mockResolvedValueOnce({username:'conta_existente',account_id:'acc-2',folder:'Clientes',folders:['Clientes','Moda']})
   .mockResolvedValueOnce({ok:true,account_id:'acc-2',username:'conta_existente',folder:'Moda',folders:['Clientes','Moda']});
  const closeSpy=vi.spyOn(window,'close').mockImplementation(()=>{});
  try {
   render(<InstagramConnect/>);
   expect(await screen.findByText('@conta_existente conectado!')).toBeInTheDocument();
   const select=screen.getByLabelText('Pasta para a conta conectada') as HTMLSelectElement;
   expect(select.value).toBe('Clientes');
   fireEvent.change(select,{target:{value:'Moda'}});
   const returnLink=screen.getByRole('link',{name:'Salvar pasta e voltar à Avança'});
   fireEvent.click(returnLink);
   await waitFor(()=>expect(loginRequest).toHaveBeenLastCalledWith('assign_folder',{state:'popup-folder',verifier,folder:'Moda'}));
   await waitFor(()=>expect(closeSpy).toHaveBeenCalledTimes(1));
  } finally {
   closeSpy.mockRestore();
  }
 });
 it('shows an error without losing the connected state when remote assign_folder fails in another browser',async()=>{
  callback('state-err');
  vi.mocked(loginRequest)
   .mockResolvedValueOnce({username:'conta_remota',account_id:'acc-3',folder:'',folders:['VIP']})
   .mockRejectedValueOnce(new Error('Não foi possível concluir a conexão. Tente novamente.'));
  render(<InstagramConnect/>);
  expect(await screen.findByText('@conta_remota conectado!')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Pasta para a conta conectada'),{target:{value:'VIP'}});
  fireEvent.click(screen.getByRole('button',{name:'Salvar pasta'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir');
  expect(screen.getByText('@conta_remota conectado!')).toBeInTheDocument();
 });
});
