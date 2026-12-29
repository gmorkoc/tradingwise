-- Agent ready: chats are unlimited. Removes the 10-chats-per-user cap added
-- in 20261030050000_agent_chat_limit.sql. The (user_id, conversation_id)
-- index from that migration stays — chat lists and deletes still use it.

drop trigger if exists agent_messages_chat_limit on public.agent_messages;
drop function if exists public.agent_messages_chat_limit();
