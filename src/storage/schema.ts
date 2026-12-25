export const encyclopediaSchema = `
  CREATE TABLE IF NOT EXISTS character_encyclopedia (
    entry_id TEXT PRIMARY KEY, character_id TEXT NOT NULL,
    title TEXT NOT NULL, tags_json TEXT NOT NULL, content TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS encyclopedia_owner
    ON character_encyclopedia(character_id, updated_at DESC, entry_id);
`
export const globalSchema = `
 CREATE TABLE app_settings(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE character_templates(id TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE skills(id TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE encrypted_secrets(template_id TEXT PRIMARY KEY,cipher BLOB NOT NULL);
 PRAGMA user_version=1;
`
export const worldSchema = `
 CREATE TABLE save_meta(save_id TEXT PRIMARY KEY,name TEXT,created_at INTEGER,updated_at INTEGER,world_tick INTEGER,weather TEXT,paused INTEGER DEFAULT 0,map_version INTEGER DEFAULT 1);
 CREATE TABLE characters(character_id TEXT PRIMARY KEY,map_id TEXT,x REAL,y REAL,facing TEXT,pose TEXT,object_id TEXT,appearance_json TEXT,partner_id TEXT,following_id TEXT,idle TEXT DEFAULT 'stand',runtime TEXT DEFAULT 'offline',mailbox_cursor INTEGER DEFAULT 0,message_cursor INTEGER DEFAULT 0);
 CREATE TABLE object_states(object_id TEXT PRIMARY KEY,state_json TEXT);
 CREATE TABLE world_book(event_seq INTEGER PRIMARY KEY,event_type TEXT,map_id TEXT,actor_id TEXT,target_id TEXT,summary TEXT,payload_json TEXT,created_at INTEGER);
 CREATE TABLE conversations(conversation_id TEXT PRIMARY KEY,scope TEXT,visible_to_json TEXT);
 CREATE TABLE messages(msg_seq INTEGER PRIMARY KEY,conversation_id TEXT,sender_id TEXT,content TEXT,map_id TEXT,created_at INTEGER);
 CREATE TABLE mailbox_items(character_id TEXT,event_seq INTEGER,priority INTEGER,delivered_at INTEGER,PRIMARY KEY(character_id,event_seq));
 CREATE TABLE character_notebooks(character_id TEXT PRIMARY KEY,markdown TEXT,updated_at INTEGER);
 CREATE TABLE character_diaries(entry_id TEXT PRIMARY KEY,character_id TEXT,title TEXT,tags_json TEXT,body TEXT,entities_json TEXT,game_time INTEGER);
 CREATE TABLE agent_sessions(save_id TEXT,character_id TEXT,session_id TEXT,thread_id TEXT,response_id TEXT,status TEXT,tool_stats_json TEXT,PRIMARY KEY(save_id,character_id));
 CREATE TABLE agent_turn_logs(turn_id TEXT PRIMARY KEY,character_id TEXT,reason TEXT,started_at INTEGER,ended_at INTEGER,tool_count INTEGER,summary TEXT,idle_report TEXT,usage_json TEXT);
 CREATE TABLE active_plans(character_id TEXT PRIMARY KEY,queue_json TEXT,step_index INTEGER,interrupt_json TEXT);
 PRAGMA user_version=1;
`
