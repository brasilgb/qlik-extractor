Precisamos complementar o projeto **Extrator Qlik Sense** com a definição completa dos módulos **Jobs, Tasks e Histórico de Execuções**.

## 1. Conceitos e responsabilidades

A estrutura deverá seguir esta hierarquia:

**Connection → Application → Report → Job → Task → Execution**

### Connection

Armazena a conexão com o Qlik Sense:

* Nome da conexão
* Endereço do servidor e porta
* Caminho dos certificados
* Tipo de ambiente: Qlik Sense local ou Qlik Cloud
* Status da conexão
* Botão para testar conexão

### Application

Representa uma aplicação disponível na conexão:

* Conexão utilizada
* Nome da aplicação
* Identificador da aplicação no Qlik
* Descrição opcional
* Status ativo/inativo

### Report

Define exatamente o que será extraído do Qlik:

* Nome e descrição
* Conexão
* Aplicação Qlik
* Template JSON
* Tags encontradas no template
* Vínculos entre tags JSON e campos, medidas ou expressões do Qlik
* Dimensões e métricas utilizadas
* Filtros fixos ou parametrizáveis
* Status de configuração
* Data da última alteração

O Report deverá ser considerado válido somente quando:

1. Possuir uma aplicação selecionada.
2. Possuir um template JSON válido.
3. Todas as tags obrigatórias estiverem vinculadas.
4. Os campos, medidas ou expressões vinculados existirem na aplicação.
5. A validação da configuração tiver sido concluída sem erros.

O `Output Format` pode ser removido, pois a saída sempre será JSON.

Depois de salvar o Report, deverá aparecer o botão **Tags**, conforme definido anteriormente. Nessa tela serão realizados os vínculos entre as variáveis encontradas no JSON e as variáveis da aplicação Qlik.

---

## 2. Módulo Jobs

O **Job** é a configuração operacional de uma extração. Ele informa qual Report será executado e o que deve acontecer com os dados extraídos.

### Campos do Job

* Nome
* Descrição opcional
* Report associado
* Status: ativo ou inativo
* Tipo de destino:

  * Somente arquivo JSON
  * PostgreSQL
  * JSON e PostgreSQL
* Nome ou padrão do arquivo JSON
* Diretório de saída
* Configuração de destino PostgreSQL
* Schema
* Tabela
* Estratégia de persistência:

  * `append`: adicionar novos registros
  * `replace`: substituir os dados existentes
  * `upsert`: inserir ou atualizar pela chave configurada
* Campos que formam a chave do `upsert`
* Tamanho do lote de gravação
* Número máximo de tentativas
* Intervalo entre tentativas
* Timeout da execução
* Política de concorrência
* Data da última execução
* Resultado da última execução

### Parâmetros

O Job poderá fornecer valores aos filtros parametrizáveis do Report, por exemplo:

* Data inicial
* Data final
* Ano
* Mês
* Filial
* Departamento
* Outros parâmetros definidos pelo Report

Esses parâmetros poderão ter:

* Valor fixo
* Valor informado manualmente
* Valor calculado na execução, como:

  * Data atual
  * Dia anterior
  * Primeiro dia do mês
  * Último dia do mês
  * Mês anterior

### Execução manual

Na tela do Job deverá existir o botão **Executar agora**.

Antes da execução, o sistema deverá:

1. Verificar se o Job está ativo.
2. Verificar se o Report associado está válido.
3. Testar ou validar a disponibilidade da conexão Qlik.
4. Resolver os parâmetros da execução.
5. Validar o destino configurado.
6. Criar um registro de execução.
7. Iniciar a extração.

A execução manual deverá utilizar exatamente o mesmo serviço interno utilizado pelas Tasks agendadas. Não devem existir duas implementações diferentes do processo de extração.

### Política de concorrência

Por padrão, o mesmo Job não poderá executar simultaneamente duas vezes.

Se uma nova execução for solicitada enquanto o Job estiver em andamento, aplicar uma política configurável:

* `reject`: rejeitar a nova solicitação
* `queue`: colocar a execução na fila
* `allow`: permitir execução paralela

O padrão deverá ser `reject`.

---

## 3. Módulo Tasks

A **Task** é responsável por disparar um ou mais Jobs manualmente ou por agendamento.

Ela não contém a regra da extração. A regra permanece no Report e a configuração operacional permanece no Job.

### Campos da Task

* Nome
* Descrição opcional
* Status: ativa, pausada ou inativa
* Tipo de disparo:

  * Manual
  * Data e hora específica
  * Intervalo
  * Diário
  * Semanal
  * Mensal
  * Expressão cron
* Fuso horário
* Data e hora inicial
* Data e hora final opcional
* Dias da semana
* Horário de execução
* Expressão cron, quando aplicável
* Próxima execução
* Última execução
* Resultado da última execução
* Jobs associados
* Ordem de execução dos Jobs
* Forma de execução:

  * Sequencial
  * Paralela
* Comportamento em caso de falha

O fuso horário padrão deverá ser:

`America/Sao_Paulo`

### Relação entre Task e Job

Uma Task poderá executar um ou vários Jobs.

Cada Job deverá apontar para somente um Report.

Exemplo:

* Task: `Carga diária das vendas`
* Job 1: `Extrair resumo das vendas`
* Job 2: `Extrair vendas por filial`
* Job 3: `Extrair metas`

Na execução sequencial, a Task deverá respeitar a ordem configurada.

### Política de falha da Task

Quando houver vários Jobs sequenciais, a Task deverá oferecer:

* `stop_on_error`: interromper os Jobs seguintes quando um falhar
* `continue_on_error`: registrar a falha e continuar os demais Jobs

O padrão deverá ser `stop_on_error`.

### Execução manual da Task

Na tela da Task deverá existir o botão **Executar agora**.

Esse botão executará todos os Jobs associados, respeitando:

* A ordem definida
* O modo sequencial ou paralelo
* A política de concorrência de cada Job
* A política de tratamento de falhas

### Agendador

O backend deverá possuir um scheduler responsável por:

1. Localizar Tasks ativas cuja próxima execução venceu.
2. Criar uma execução da Task.
3. Disparar os Jobs relacionados.
4. Atualizar a próxima execução.
5. Registrar os resultados.

O agendador não deve manter a única informação da agenda apenas em memória. As Tasks e suas próximas execuções deverão ficar persistidas no banco, permitindo reiniciar o container sem perder os agendamentos.

Em ambiente com mais de uma instância do backend, deverá existir um mecanismo de lock para impedir que a mesma Task seja iniciada duas vezes.

---

## 4. Histórico de execuções

O sistema deverá registrar separadamente:

* Execução da Task
* Execução de cada Job
* Logs e etapas da extração

### Estados de uma execução

Utilizar os estados:

* `pending`: aguardando início
* `queued`: aguardando na fila
* `running`: em execução
* `success`: concluída com sucesso
* `partial_success`: somente parte dos Jobs foi concluída
* `failed`: falhou
* `cancelled`: cancelada
* `timeout`: tempo máximo excedido
* `skipped`: não executada por regra de concorrência ou dependência

### Dados da execução da Task

* Identificador
* Task
* Tipo de disparo: manual ou agendado
* Data e hora programada
* Data e hora de início
* Data e hora de término
* Status
* Total de Jobs
* Jobs concluídos
* Jobs com erro
* Mensagem de resultado

### Dados da execução do Job

* Identificador
* Task de origem, quando houver
* Job
* Report utilizado
* Usuário que iniciou, quando manual
* Parâmetros resolvidos
* Data e hora de início
* Data e hora de término
* Status
* Quantidade de registros lidos do Qlik
* Quantidade de registros transformados
* Quantidade de registros gravados
* Quantidade de registros rejeitados
* Caminho ou identificação do JSON gerado
* Destino PostgreSQL utilizado
* Número de tentativas
* Mensagem de erro
* Resumo do resultado

### Logs

Cada execução deverá registrar etapas como:

1. Validação do Job
2. Conexão com o Qlik
3. Abertura da aplicação
4. Aplicação de filtros
5. Criação ou leitura do objeto Qlik
6. Paginação dos dados
7. Transformação pelo template JSON
8. Validação do JSON
9. Geração do arquivo
10. Persistência no PostgreSQL
11. Finalização e limpeza da sessão

Os logs devem possuir:

* Data e hora
* Nível: `info`, `warning` ou `error`
* Etapa
* Mensagem
* Detalhes técnicos opcionais

Não registrar certificados, senhas, tokens ou outros dados sensíveis nos logs.

---

## 5. Fluxo completo de execução

O fluxo deverá ser:

1. Task dispara um Job ou o usuário clica em **Executar agora**.
2. O backend cria o registro da execução.
3. O Job carrega o Report associado.
4. O sistema valida conexão, aplicação, template e tags.
5. Os parâmetros do Job são resolvidos.
6. O backend conecta ao Qlik Sense.
7. A aplicação configurada é aberta.
8. Filtros e seleções são aplicados.
9. Os dados são extraídos com paginação.
10. Os campos Qlik são vinculados às tags do template.
11. O JSON final é produzido e validado.
12. O arquivo JSON é salvo, quando configurado.
13. Os registros são persistidos no PostgreSQL, quando configurado.
14. Contadores, status e logs são atualizados.
15. A sessão e os objetos temporários do Qlik são encerrados.
16. A Task calcula e salva sua próxima execução.

---

## 6. Regras importantes

* Não permitir Job sem Report válido.
* Não permitir Task sem pelo menos um Job.
* Não apagar fisicamente Reports, Jobs ou Tasks que possuam histórico; utilizar exclusão lógica ou status inativo.
* Alterações futuras no Report não poderão mudar silenciosamente o histórico de uma execução anterior.
* Cada execução deverá guardar um snapshot ou versão da configuração utilizada.
* Senhas, tokens e certificados deverão ser armazenados de forma segura.
* O frontend nunca deverá receber credenciais sensíveis.
* Toda extração deverá trabalhar com paginação para evitar estouro de memória.
* Em caso de falha na gravação PostgreSQL, evitar dados parciais quando a estratégia exigir atomicidade.
* Para `upsert`, exigir a definição de pelo menos uma chave.
* A repetição de uma execução não deverá gerar duplicidade quando o Job estiver configurado como `upsert`.
* O cancelamento deverá encerrar a operação com segurança e liberar a sessão do Qlik.
* Reiniciar o backend ou container não poderá apagar Tasks, histórico ou configurações.
* Uma execução interrompida pelo reinício deverá ser marcada como falha/interrompida durante a recuperação do serviço.

---

## 7. Telas necessárias

### Lista de Jobs

Exibir:

* Nome
* Report
* Aplicação
* Destino
* Status
* Última execução
* Resultado
* Ações: editar, executar, duplicar, desativar e histórico

### Cadastro/Edição de Job

Organizar em seções:

1. Identificação
2. Report associado
3. Parâmetros
4. Destino JSON
5. Destino PostgreSQL
6. Estratégia de persistência
7. Tentativas, timeout e concorrência

### Lista de Tasks

Exibir:

* Nome
* Tipo de agenda
* Status
* Última execução
* Próxima execução
* Resultado
* Ações: editar, executar, pausar, ativar, desativar e histórico

### Cadastro/Edição de Task

Organizar em seções:

1. Identificação
2. Agendamento
3. Jobs associados
4. Ordem e modo de execução
5. Política de falhas
6. Resumo da próxima execução

### Histórico

Permitir filtros por:

* Período
* Task
* Job
* Report
* Aplicação
* Status
* Execução manual ou agendada

Ao abrir uma execução, mostrar:

* Resumo
* Parâmetros
* Contadores
* Arquivo JSON
* Persistência PostgreSQL
* Logs em ordem cronológica
* Erro detalhado, quando houver

---

## 8. Critérios mínimos de homologação

A implementação será considerada pronta quando for possível:

1. Criar um Report com template JSON e vínculos válidos.
2. Criar um Job associado ao Report.
3. Executar o Job manualmente.
4. Gerar um JSON correto com dados reais do Qlik.
5. Gravar os dados no PostgreSQL.
6. Criar uma Task agendada.
7. Executar automaticamente o Job no horário configurado.
8. Reiniciar o container e preservar o agendamento.
9. Consultar o histórico completo da execução.
10. Visualizar quantidade extraída, gravada e rejeitada.
11. Simular uma falha e visualizar seu registro.
12. Reexecutar um Job com `upsert` sem duplicar registros.
13. Bloquear duas execuções simultâneas do mesmo Job quando a política for `reject`.
14. Executar vários Jobs sequencialmente por meio de uma única Task.

Antes de implementar, analise a estrutura atual do projeto e reaproveite entidades, padrões, componentes, serviços e convenções já existentes. Não recrie módulos que já estejam parcialmente implementados. Ao final, informe os arquivos criados e alterados, decisões técnicas adotadas, migrações aplicadas e os testes executados.
