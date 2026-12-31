const COMMAND_LIST = `\
/newyear - Новый год  
/christmas - Рождество  
/summer - Лето

/birthday - День рождения

/date - Любая дата  
/customdate - Мои даты

/help - Помощь
` as const;

const HELP_MESSAGE = `\
**Список команд**

${COMMAND_LIST}
` as const;

export { HELP_MESSAGE };
