// Draws the same things by a three.js release and by this branch, and compares the pictures and the time.
//
//   node test/against-upstream/run.mjs <release> uses
//   node test/against-upstream/run.mjs <release> examples [<part>/<parts>] [<name>...]
//
// <release> is a folder with `build` and `examples` of the release the branch starts from. This branch is
// taken from its own `build`, so build it first. Needs Playwright, and a graphics card for the time to mean
// anything. OUT is the folder for the results, PAGES how many examples are drawn at once, CHROME a browser to use instead of Playwright's.

/* global Buffer, btoa, console, document, HTMLCanvasElement, performance, process, URL, window */

import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const OURS = path.resolve( HERE, '../..' );
const [ release, what, ...rest ] = process.argv.slice( 2 );
const UPSTREAM = path.resolve( release );
const OUT = path.resolve( process.env.OUT ?? 'against-upstream' );
fs.mkdirSync( OUT, { recursive: true } );

const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', mp4: 'video/mp4', webm: 'video/webm' };

// The time a frame's outermost render() takes on the main thread, by the clock the page does not get.
const timed = ( code ) => code.replace( 'this.render = function ( scene, camera ) {', `this.render = function ( scene, camera ) {
	const timing = globalThis.__timing;
	if ( timing === undefined || timing.inside ) return __draw.call( this, scene, camera );
	timing.inside = true;
	const from = timing.now();
	try { return __draw.call( this, scene, camera ); } finally { timing.inside = false; timing.took += timing.now() - from; timing.calls ++; }
};
const __draw = function ( scene, camera ) {` );

const server = http.createServer( ( request, response ) => {

	const [ , side, ...parts ] = decodeURIComponent( new URL( request.url, 'http://x' ).pathname ).split( '/' );
	const name = parts.join( '/' );
	const roots = side === 'ours' ? [ OURS, UPSTREAM ] : side === 'upstream' ? [ UPSTREAM ] : [];
	let file = roots.map( ( root ) => path.join( root, name ) ).find( ( one ) => fs.existsSync( one ) && fs.statSync( one ).isFile() );
	if ( side === 'uses.html' ) file = path.join( HERE, 'uses.html' );
	if ( file === undefined ) return response.writeHead( 404 ).end();

	const headers = { 'Content-Type': TYPES[ path.extname( file ).slice( 1 ) ] ?? 'application/octet-stream' };

	if ( name === 'build/three.module.js' && what === 'examples' ) {

		const code = timed( fs.readFileSync( file, 'utf8' ) );
		if ( code.includes( '__timing' ) === false ) throw new Error( 'render() is not where it was: see timed()' );
		return response.writeHead( 200, headers ).end( code );

	}

	const { size } = fs.statSync( file );
	const range = /bytes=(\d+)-(\d*)/.exec( request.headers.range ?? '' );
	const [ start, end ] = range ? [ + range[ 1 ], range[ 2 ] ? + range[ 2 ] : size - 1 ] : [ 0, size - 1 ];
	if ( range ) headers[ 'Content-Range' ] = `bytes ${ start }-${ end }/${ size }`;
	response.writeHead( range ? 206 : 200, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': Math.max( 0, end - start + 1 ) } );
	if ( size === 0 ) return response.end();
	fs.createReadStream( file, { start, end } ).pipe( response );

} );

await new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', resolve ) );
const address = `http://127.0.0.1:${ server.address().port }`;

const browser = await chromium.launch( {
	executablePath: process.env.CHROME,
	headless: process.env.DISPLAY === undefined,
	args: [ '--enable-gpu', '--ignore-gpu-blocklist', '--js-flags=--expose-gc', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows' ]
} );

// --- an example, its clock and its chance held

function hold() {

	const now = performance.now.bind( performance );
	window.__timing = { now, inside: false, took: 0, calls: 0 };

	let clock = 0, seed = 1, waiting = new Map(), id = 0;
	Math.random = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	performance.now = () => clock;
	Date.now = () => 1700000000000 + clock;
	window.requestAnimationFrame = ( call ) => ( waiting.set( ++ id, call ), id );
	window.cancelAnimationFrame = ( id ) => waiting.delete( id );

	// The pointer lies wherever the machine has it.
	for ( const type of [ 'pointermove', 'pointerenter', 'pointerover', 'mousemove', 'mouseenter', 'mouseover' ] ) window.addEventListener( type, ( event ) => event.stopImmediatePropagation(), true );

	const { getContext } = HTMLCanvasElement.prototype;
	HTMLCanvasElement.prototype.getContext = function ( type, options ) {

		return getContext.call( this, type, /webgl/.test( type ) ? { ...options, preserveDrawingBuffer: true } : options );

	};

	window.__frames = ( count ) => {

		for ( let i = 0; i < count; i ++ ) {

			clock += 1000 / 60;
			const calls = waiting;
			waiting = new Map();
			for ( const call of calls.values() ) call( clock );

		}

	};

	window.__picture = () => {

		const all = document.createElement( 'canvas' );
		all.width = 640;
		all.height = 400;
		const context = all.getContext( '2d', { willReadFrequently: true } );

		for ( const canvas of document.querySelectorAll( 'canvas' ) ) {

			const { x, y, width, height } = canvas.getBoundingClientRect();
			// a panel of numbers on the frame's time is no part of the picture
			if ( width > 100 && height > 60 && canvas.width > 0 && canvas.height > 0 ) context.drawImage( canvas, x, y, width, height );

		}

		const { data } = context.getImageData( 0, 0, 640, 400 );
		let text = '';
		for ( let i = 0; i < data.length; i += 8192 ) text += String.fromCharCode( ...data.subarray( i, i + 8192 ) );
		return btoa( text );

	};

}

async function draw( side, name ) {

	const context = await browser.newContext( { viewport: { width: 640, height: 400 } } );
	const page = await context.newPage(), said = [];
	page.on( 'pageerror', ( error ) => said.push( String( error ).slice( 0, 200 ) ) );
	page.on( 'console', ( message ) => ( message.type() === 'error' || /GL_INVALID|THREE\./.test( message.text() ) ) && said.push( message.text().slice( 0, 200 ).replaceAll( `${ address }/${ side }`, '' ).replace( /0x[0-9a-f]+/g, '' ) ) );
	await page.route( ( url ) => url.origin !== address && /^http/.test( url.protocol ), ( route ) => ( said.push( 'outside: ' + route.request().url().slice( 0, 120 ) ), route.abort() ) );

	try {

		await page.addInitScript( hold );
		await page.goto( `${ address }/${ side }/examples/${ name }.html`, { waitUntil: 'load', timeout: 30000 } );
		await page.waitForLoadState( 'networkidle', { timeout: 20000 } ).catch( () => said.push( 'never idle' ) );
		await page.waitForTimeout( 500 );
		await page.evaluate( '__frames( 5 )' );
		await page.waitForTimeout( 300 );
		await page.waitForLoadState( 'networkidle', { timeout: 10000 } ).catch( () => {} );
		await page.evaluate( '__frames( 30 ); __timing.took = __timing.calls = 0; __frames( 60 )' );
		const { took, calls } = await page.evaluate( '( { took: __timing.took, calls: __timing.calls } )' );
		const pixels = Buffer.from( await page.evaluate( '__picture()' ), 'base64' );
		return { pixels, said, took: calls === 0 ? null : took / 60, calls };

	} catch ( error ) {

		return { said: [ ...said, String( error ).slice( 0, 200 ) ] };

	} finally {

		await context.close();

	}

}

function apart( a, b ) {

	let count = 0, most = 0;

	for ( let i = 0; i < a.length; i += 4 ) {

		const by = Math.max( Math.abs( a[ i ] - b[ i ] ), Math.abs( a[ i + 1 ] - b[ i + 1 ] ), Math.abs( a[ i + 2 ] - b[ i + 2 ] ) );
		if ( by > 0 ) count ++;
		most = Math.max( most, by );

	}

	return { pixels: count, most };

}

async function example( name ) {

	// The release before and after: what is not the same twice by itself says nothing about the branch.
	const before = await draw( 'upstream', name ), ours = await draw( 'ours', name ), after = await draw( 'upstream', name );
	if ( [ before, ours, after ].some( ( { pixels } ) => pixels === undefined ) ) return { name, failed: { upstream: before.said, ours: ours.said } };

	const news = ours.said.filter( ( line ) => before.said.includes( line ) === false && after.said.includes( line ) === false );
	const blank = before.pixels.every( ( value, i ) => value === before.pixels[ i % 4 ] );
	const result = { name, blank, itself: apart( before.pixels, after.pixels ), ours: apart( before.pixels, ours.pixels ), news, calls: ours.calls, took: [ before.took, ours.took, after.took ], said: before.said };

	if ( result.ours.pixels > 0 ) {

		fs.writeFileSync( path.join( OUT, `${ name }.upstream.rgba` ), before.pixels );
		fs.writeFileSync( path.join( OUT, `${ name }.ours.rgba` ), ours.pixels );

	}

	return result;

}

let bad = 0;

try {

	if ( what === 'uses' ) {

		const page = await browser.newPage(), said = [];
		page.on( 'pageerror', ( error ) => said.push( String( error ) ) );
		page.on( 'console', ( message ) => message.type() !== 'log' && said.push( message.text().slice( 0, 400 ) ) );
		await page.goto( `${ address }/uses.html` );
		await page.waitForFunction( 'window.compare', null, { timeout: 30000 } );
		const { pictures, speed, held } = await page.evaluate( 'compare()' );

		for ( const [ name, pixels ] of Object.entries( pictures ) ) if ( pixels !== 0 ) bad ++, console.log( 'PICTURE', name, pixels );
		for ( const [ name, { upstream, ours, percent } ] of Object.entries( speed ) ) {

			if ( percent > 10 ) bad ++;
			console.log( percent > 10 ? 'SLOWER' : 'time', `${ name }: ${ upstream } > ${ ours } ms, ${ percent }%` );

		}

		if ( held.ours > held.upstream ) bad ++, console.log( 'HELD', JSON.stringify( held ) );
		const wrong = said.filter( ( line ) => /Multiple instances|favicon|404/.test( line ) === false );
		if ( wrong.length > 0 ) bad ++, console.log( 'SAID', wrong.slice( 0, 5 ).join( '\n' ) );
		console.log( `${ Object.keys( pictures ).length } pictures, ${ bad } faults` );
		fs.writeFileSync( path.join( OUT, 'uses.json' ), JSON.stringify( { pictures, speed, held, said }, null, '\t' ) );

	} else {

		const [ part, parts ] = /^\d+\/\d+$/.test( rest[ 0 ] ?? '' ) ? rest.shift().split( '/' ).map( Number ) : [ 1, 1 ];
		const folder = path.join( UPSTREAM, 'examples' );
		const names = rest.length > 0 ? rest : fs.readdirSync( folder ).filter( ( file ) => file.endsWith( '.html' ) && /^(webgpu_|index)/.test( file ) === false &&
			/three\.webgpu|three\/webgpu/.test( fs.readFileSync( path.join( folder, file ), 'utf8' ) ) === false ).map( ( file ) => file.slice( 0, - 5 ) );
		const mine = names.filter( ( _, i ) => i % parts === part - 1 ), results = [];

		// one page at a time where the times are to be read
		await Promise.all( Array.from( { length: + ( process.env.PAGES ?? 2 ) }, async () => {

			for ( let name = mine.shift(); name !== undefined; name = mine.shift() ) {

				const result = await example( name );
				results.push( result );
				const wrong = result.failed ? '' : ( result.ours.pixels > result.itself.pixels * 1.5 + 5 || result.news.length > 0 ) ? 'APART' : 'same';
				if ( wrong === 'APART' ) bad ++;
				console.log( result.failed ? 'FAILED' : wrong, JSON.stringify( result ) );
				fs.writeFileSync( path.join( OUT, 'examples.json' ), JSON.stringify( results, null, '\t' ) );

			}

		} ) );

		console.log( `${ results.length } examples, ${ bad } apart` );

	}

} finally {

	await browser.close();
	server.close();

}

process.exitCode = bad > 0 && process.env.REPORT_ONLY === undefined ? 1 : 0;
