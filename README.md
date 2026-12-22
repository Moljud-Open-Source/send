# Edge Send

Orquestrador de disparos HTTPS agendados: recebe o cadastro de uma requisição (endereço, headers, corpo), dispara no horário definido, tenta de novo em caso de falha e pode repetir de forma recorrente.

Como usar, configurar e chamar a API está em [sandbox/LEIAME.md](sandbox/LEIAME.md).

Feito com [Redoma](https://github.com/Moljud-Open-Source/Redoma), um template TypeScript para Cloudflare Workers e Linux que mantém o app em um sandbox. O manual dos comandos é [redoma/README.md](redoma/README.md).

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run test
```

## Licença

O código é [MIT](LICENSE). A marca da Moljud, em `sandbox/public/label/`, não é: veja [LICENSE-BRAND.md](LICENSE-BRAND.md).
